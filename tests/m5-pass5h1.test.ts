import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeLoS25D,
  evaluateTargetCover25D,
  getBaseRadiiInches,
} from "../src/engine/geometry";
import { createBlankMatchState } from "../src/engine/state";
import type { MatchState, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  collectGroundPointLoSOccluders,
  evaluateActivationEconomy,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  filterCombatActionsForMenuGroup,
  getProvingGroundBench,
  previewUnitSpecialActionRoll,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  evaluateSpecialActionsButtonState,
  evaluateStartingDownStandUpBlock,
  shouldShowActivationSpellButton,
} from "../src/ui/activationBar";
import {
  BLAST_GROUND_INNER_CORE_SNAP_RATIO,
  findInnerCoreBlastSnapTargetUnitId,
} from "../src/ui/combatPanel";
import { resolveUnitInheritedWarbandRules } from "../src/ui/rightSidebar";

function findByCode(
  state: MatchState,
  side: "south" | "north",
  code: string
): UnitProfile {
  const found = state.rosters[side].profiles.find((p) => p.code === code);
  assert.ok(found, `Expected ${side} unit [${code}]`);
  return found;
}

function activateUnitDirect(state: MatchState, unitId: string, override = false): MatchState {
  const next = structuredClone(state);
  const p =
    next.rosters.south.profiles.find((u) => u.id === unitId) ??
    next.rosters.north.profiles.find((u) => u.id === unitId);
  assert.ok(p, `Unit ${unitId} not found`);
  const u = next.units[unitId]!;
  next.activeSide = p.side;
  next.activeActivation = {
    unitId,
    fireteamPartnerId: null,
    beganActivationDown: u.flags.includes("down"),
    downDecision: u.flags.includes("down") ? "pending" : "not_needed",
    stoodUpFromDown: false,
    movementSlot: null,
    moveAllowanceInches: p.move,
    moveUsedInches: 0,
    moveStartPose: null,
    chargeTargetIds: [],
    dashAttempted: false,
    dashPassed: false,
    dashFailedEndPending: false,
    dashAllowanceInches: p.move,
    dashUsedInches: 0,
    dashStartPose: null,
    activeDragMode: "idle",
    shootUsed: false,
    shootWasAssault: false,
    shootWasHeavy: false,
    fightUsed: false,
    fightWeaponsUsed: [],
    spellsCastIds: [],
    taediumRiskyPending: false,
    appliedTriggers: [],
    refereeOverride: override,
  };
  return next;
}

describe("Milestone M5H.1 — Playtest Polish for 5F & 5H", () => {
  it("1. Sunken -2.0\" Bench Trenches act as open-top pits (clear downward LoS from rim + trench rim Cover from further back)", () => {
    for (const benchId of ["new_antioch_5f", "heretic_5h", "sloth_6c"] as const) {
      const bench = getProvingGroundBench(benchId)!;
      const st = bench.buildState();
      const sunkenTrenches = st.terrain.filter((t) => t.floorZ <= -1.5);
      assert.ok(sunkenTrenches.length >= 1, `${benchId} must have a sunken trench`);
      for (const tr of sunkenTrenches) {
        assert.equal(
          tr.blockingZ,
          tr.floorZ,
          `${benchId} sunken trench "${tr.id}" must set blockingZ === floorZ (${tr.floorZ}) so it does not form a solid z=0 roof`
        );
      }
    }

    // ?bench=new_antioch_5f Station 1: [N_SHRP] at northern trench rim (y=14.7, z=0) looking down at [CE] (7.0, 12.5, z=-2.0)
    const naState = getProvingGroundBench("new_antioch_5f")!.buildState();
    const ce = findByCode(naState, "south", "CE");
    const shrp = findByCode(naState, "north", "N_SHRP");
    const uCe = naState.units[ce.id]!;
    const uShrp = naState.units[shrp.id]!;

    const rimState = structuredClone(naState);
    rimState.units[shrp.id] = { ...uShrp, x: 7.0, y: 14.7, z: 0 };

    const rimLoS = computeLoS25D({
      observerProfile: shrp,
      observerState: rimState.units[shrp.id]!,
      targetProfile: ce,
      targetState: rimState.units[ce.id]!,
      terrain: rimState.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
      infiniteHeightTags: v1_0Ruleset.los?.infiniteHeightTags,
    });
    assert.equal(
      rimLoS.status,
      "CLEAR",
      "[N_SHRP] at northern trench lip must have CLEAR downward True LoS onto [CE] at z=-2.0\""
    );

    const shrpActions = extractUnitCombatActions(rimState, v1_0Ruleset, shrp.id, {
      ignoreActivationLocks: true,
    });
    const amr = shrpActions.find((a) => a.sourceId === "eq_antimaterielrifle");
    assert.ok(amr, "[N_SHRP] must carry Anti-Materiel Rifle");
    const rimPreview = buildCombatPreviewContext({
      state: rimState,
      ruleset: v1_0Ruleset,
      attackerId: shrp.id,
      action: amr,
      targetUnitId: ce.id,
    });
    assert.equal(
      rimPreview?.legality.legal,
      true,
      "[N_SHRP] at northern trench rim must legally shoot [CE] in -2.0\" trench"
    );

    // Stepped slightly back from rim (y=16.0): ray sees CE's head over lip but base is obscured -> PARTIAL + Cover!
    const midState = structuredClone(naState);
    midState.units[shrp.id] = { ...uShrp, x: 7.0, y: 16.0, z: 0 };
    const midLoS = computeLoS25D({
      observerProfile: shrp,
      observerState: midState.units[shrp.id]!,
      targetProfile: ce,
      targetState: uCe,
      terrain: midState.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
      infiniteHeightTags: v1_0Ruleset.los?.infiniteHeightTags,
    });
    assert.equal(midLoS.status, "PARTIAL", "Stepped back from trench rim should see upper silhouette (PARTIAL)");
    const midCover = evaluateTargetCover25D({
      observerProfile: shrp,
      observerState: midState.units[shrp.id]!,
      targetProfile: ce,
      targetState: uCe,
      terrain: midState.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
      los: midLoS,
    });
    assert.equal(
      midCover.hasCover,
      true,
      "[CE] inside -2.0\" sunken trench must still receive trench rim Cover when obscured by lip"
    );
  });

  it("2. BLAST ground-point LoS excludes unit self-cylinder beneath its own base, and <=0.55*r gently snaps to direct unit targeting while >0.55*r stays ground-targeted", () => {
    const hState = getProvingGroundBench("heretic_5h")!.buildState();
    const aw = findByCode(hState, "south", "AW");
    const nDuck = findByCode(hState, "north", "N_DUCK");
    const nMhi = findByCode(hState, "north", "N_MHI");
    const uMhi = hState.units[nMhi.id]!;
    const { rx } = getBaseRadiiInches(nMhi.base);

    const awActions = extractUnitCombatActions(hState, v1_0Ruleset, aw.id, {
      ignoreActivationLocks: true,
    });
    const bomb = awActions.find((a) => a.isInfernalBomb);
    assert.ok(bomb && bomb.allowGroundPointTarget, "Artillery Witch must have ground-targetable Infernal Bomb");

    // Place a ground-point inside open-ground [N_MHI]'s base footprint (far side of body-core so ray passes through own cylinder)
    const farUnderBase = { x: uMhi.x + rx * 0.4, y: uMhi.y + rx * 0.4, z: uMhi.z };
    const outerRimPoint = { x: uMhi.x + rx * 0.75, y: uMhi.y, z: uMhi.z };
    const innerCorePoint = {
      x: uMhi.x + rx * (BLAST_GROUND_INNER_CORE_SNAP_RATIO - 0.15),
      y: uMhi.y,
      z: uMhi.z,
    };

    // Self-cylinder exclusion helper drops N_MHI from occluders for points inside its base footprint
    const occUnder = collectGroundPointLoSOccluders(
      hState,
      v1_0Ruleset.statusFlags,
      farUnderBase,
      [aw.id]
    );
    assert.equal(
      occUnder.some((o) => o.id === nMhi.id),
      false,
      "Unit whose footprint contains ground point must be excluded from occluders"
    );

    // Ground-point preview on the far side of [N_MHI]'s own base is NOT self-blocked by [N_MHI]'s own body-core!
    const underPreview = buildCombatPreviewContext({
      state: hState,
      ruleset: v1_0Ruleset,
      attackerId: aw.id,
      action: bomb,
      targetPoint: farUnderBase,
    });
    assert.equal(
      underPreview?.legality.legal,
      true,
      `Ground-point LoS beneath [N_MHI] must not be self-blocked (got: ${underPreview?.legality.reason})`
    );

    // Gentle inner-core snap: <= 0.55 * baseRadius snaps to N_MHI, > 0.55 * baseRadius stays null (ground-targeted)
    const snappedInner = findInnerCoreBlastSnapTargetUnitId({
      state: hState,
      ruleset: v1_0Ruleset,
      attackerId: aw.id,
      action: bomb,
      worldPoint: innerCorePoint,
    });
    assert.equal(
      snappedInner,
      nMhi.id,
      "Pointer within <= 0.55 * baseRadius of legal enemy center must snap to direct unit targeting"
    );

    const snappedOuter = findInnerCoreBlastSnapTargetUnitId({
      state: hState,
      ruleset: v1_0Ruleset,
      attackerId: aw.id,
      action: bomb,
      worldPoint: outerRimPoint,
    });
    assert.equal(
      snappedOuter,
      null,
      "Pointer in outer base rim (> 0.55 * baseRadius) must stay ground-targeted (no rim magnetization)"
    );

    // Direct targeting triggers Infernal Strike (DEADLY 3D6) on [N_DUCK]
    const directPreview = buildCombatPreviewContext({
      state: hState,
      ruleset: v1_0Ruleset,
      attackerId: aw.id,
      action: bomb,
      targetUnitId: nDuck.id,
    });
    assert.equal(directPreview?.targetDefense?.infernalStrikeDeadly, true);

    // Ground-point splash across Station 1 [N_DUCK] Cover wall (y=18.7..19.2) triggers Duck (-1 InjD) on [N_DUCK]
    const duckSplashPreview = buildCombatPreviewContext({
      state: hState,
      ruleset: v1_0Ruleset,
      attackerId: aw.id,
      action: bomb,
      targetPoint: { x: 5.0, y: 17.5, z: 0 },
    });
    const duckVictim = duckSplashPreview?.affectedTargets?.find(
      (t) => t.unitId === nDuck.id
    );
    assert.ok(duckVictim, "[N_DUCK] must be caught in 3\" Infernal Bomb splash across wall");
    assert.equal(
      duckVictim.defense.infernalBombDuckApplied,
      true,
      "Infernal Bomb splash across Cover wall must trigger Duck (-1 InjD)"
    );
  });

  it("3. ActivationBar helpers hide Spell on non-casters, block Taedium on non-Sloth even with Override ON, expose ★ Actions across Court/5F/5H, and report Kneel Before Me pin", () => {
    // 3A. Non-Sloth, non-caster with Referee Override ON: NO Taedium leak & NO Spell clutter
    const hStateBase = getProvingGroundBench("heretic_5h")!.buildState();
    const aw = findByCode(hStateBase, "south", "AW");
    const hStateAw = activateUnitDirect(hStateBase, aw.id, true);
    const awEcon = evaluateActivationEconomy(hStateAw, v1_0Ruleset, aw.id);
    assert.ok(awEcon);
    assert.equal(
      awEcon.taediumStatus.visible,
      false,
      "⚡ Taedium must NEVER leak onto non-Sloth Artillery Witch even with Referee Override ON"
    );
    assert.equal(
      shouldShowActivationSpellButton(awEcon),
      false,
      "✦ Spell must be hidden on non-caster Artillery Witch"
    );

    // 3B. Sloth caster: shows both ✦ Spell and ⚡ Taedium
    const slStateBase = getProvingGroundBench("sloth_6c")!.buildState();
    const sr = findByCode(slStateBase, "south", "SR");
    const slStateSr = activateUnitDirect(slStateBase, sr.id, false);
    const srEcon = evaluateActivationEconomy(slStateSr, v1_0Ruleset, sr.id);
    assert.ok(srEcon);
    assert.equal(srEcon.taediumStatus.visible, true);
    assert.equal(shouldShowActivationSpellButton(srEcon), true);

    // 3C. Sloth Station 1 Torture folded into ★ Actions (NOT Fight) + checklist updated
    assert.match(
      getProvingGroundBench("sloth_6c")!.checklist[0],
      /★ Actions → Torture/i
    );
    const yf = findByCode(slStateBase, "south", "YF");
    const slStateYf = activateUnitDirect(slStateBase, yf.id, false);
    const yfSpecial = evaluateSpecialActionsButtonState(slStateYf, v1_0Ruleset, yf.id);
    assert.equal(yfSpecial.visible, true);
    assert.equal(yfSpecial.enabled, true);
    assert.ok(yfSpecial.actions.some((a) => a.actionId === "torture" && a.enabled));
    const yfFight = filterCombatActionsForMenuGroup(
      extractUnitCombatActions(slStateYf, v1_0Ruleset, yf.id),
      "fight"
    );
    assert.equal(
      yfFight.some((a) => a.actionMode === "torture"),
      false,
      "Torture must not appear in Fight menu group"
    );

    // 3D. New Antioch 5F Special ACTIONs (Aim, Fortify, God is With Us!, Arise and be Healed!, Blessed Psalm, Away Serpents!)
    const naStateBase = getProvingGroundBench("new_antioch_5f")!.buildState();
    const sp = findByCode(naStateBase, "south", "SP");
    const ce = findByCode(naStateBase, "south", "CE");
    const lec = findByCode(naStateBase, "south", "LEC");
    const hw = findByCode(naStateBase, "south", "HW");
    const ec = findByCode(naStateBase, "south", "EC");

    const spActs = extractUnitSpecialActions(activateUnitDirect(naStateBase, sp.id), v1_0Ruleset, sp.id);
    assert.ok(spActs.some((a) => a.actionId === "aim" && a.enabled), "Sniper Priest exposes Aim ACTION");
    const ceActs = extractUnitSpecialActions(activateUnitDirect(naStateBase, ce.id), v1_0Ruleset, ce.id);
    assert.ok(ceActs.some((a) => a.actionId === "fortify" && a.enabled), "Combat Engineer exposes Fortify ACTION");
    const lecActs = extractUnitSpecialActions(activateUnitDirect(naStateBase, lec.id), v1_0Ruleset, lec.id);
    assert.ok(lecActs.some((a) => a.actionId === "god_is_with_us" && a.enabled), "Papal Lector exposes God is With Us!");
    assert.ok(lecActs.some((a) => a.actionId === "arise_and_be_healed" && a.enabled), "Papal Lector exposes Arise and be Healed!");
    const hwActs = extractUnitSpecialActions(activateUnitDirect(naStateBase, hw.id), v1_0Ruleset, hw.id);
    assert.ok(hwActs.some((a) => a.actionId === "blessed_psalm" && a.enabled), "Holy Warrior exposes Blessed Psalm");
    const ecActs = extractUnitSpecialActions(activateUnitDirect(naStateBase, ec.id), v1_0Ruleset, ec.id);
    assert.ok(ecActs.some((a) => a.actionId === "away_serpents" && a.enabled), "Éire Cleric exposes Away Serpents!");

    // Execute Aim ACTION via matchActions & confirm sniper_aim_active trigger applied
    const spActive = activateUnitDirect(naStateBase, sp.id);
    const aimRes = applyMatchAction(
      spActive,
      { type: "unit_special_action", side: "south", unitId: sp.id, actionId: "aim", manualActionDice: [6, 5, 4, 3] },
      v1_0Ruleset
    );
    assert.equal(aimRes.ok, true);
    assert.ok(aimRes.state.activeActivation?.appliedTriggers.includes("sniper_aim_active"));

    // 3E. Heretic 5H Special ACTIONs (Hide, Fade, Price of Greed, Blood Frenzy)
    const dc = findByCode(hStateBase, "south", "DC");
    const aby = findByCode(hStateBase, "south", "ABY");
    const avp = findByCode(hStateBase, "south", "AVP");
    const nrr = findByCode(hStateBase, "south", "NRR");
    const nMhi = findByCode(hStateBase, "north", "N_MHI");

    const dcActs = extractUnitSpecialActions(activateUnitDirect(hStateBase, dc.id), v1_0Ruleset, dc.id);
    assert.ok(dcActs.some((a) => a.actionId === "hide" && a.enabled), "Death Commando exposes Hide ACTION");
    const abyActs = extractUnitSpecialActions(activateUnitDirect(hStateBase, aby.id), v1_0Ruleset, aby.id);
    assert.ok(abyActs.some((a) => a.actionId === "fade" && a.enabled), "Abyssal Commando exposes Fade ACTION");
    const avpState = activateUnitDirect(hStateBase, avp.id);
    const avpActs = extractUnitSpecialActions(avpState, v1_0Ruleset, avp.id);
    const pogOpt = avpActs.find((a) => a.actionId === "price_of_greed");
    assert.ok(pogOpt && pogOpt.enabled, "Avarice Priest exposes Price of Greed ACTION");
    const pogPreview = previewUnitSpecialActionRoll({
      state: avpState,
      ruleset: v1_0Ruleset,
      unitId: avp.id,
      option: pogOpt,
      targetUnitId: nMhi.id,
    });
    assert.ok(pogPreview.priceOfGreedInjury, "Price of Greed preview includes live Injury odds");
    assert.equal(pogPreview.priceOfGreedInjury.armourFlat, -3);
    const nrrActs = extractUnitSpecialActions(activateUnitDirect(hStateBase, nrr.id), v1_0Ruleset, nrr.id);
    assert.ok(nrrActs.some((a) => a.actionId === "blood_frenzy" && a.enabled), "Raider exposes Shark Tooth Blood Frenzy");

    // 3F. Kneel Before Me Stand-Up Pin Reason on Down [N_DN] within <=1" of [AVP] Standard of Mammon
    const nDn = findByCode(hStateBase, "north", "N_DN");
    const pinBlock = evaluateStartingDownStandUpBlock(hStateBase, v1_0Ruleset, nDn.id);
    assert.equal(pinBlock.blocked, true, "Down [N_DN] within 1\" of [AVP] Standard of Mammon must be pinned");
    assert.equal(pinBlock.bearerCode, "AVP");
    assert.match(pinBlock.badgeText ?? "", /Kneel Before Me \(Standard of Mammon ≤1"\)/);
  });

  it("4. Inherited Warband rules appear on non-Mercenary datasheets & combat previews expose Ignore Long Range / Melt Armour flags", () => {
    const hState = getProvingGroundBench("heretic_5h")!.buildState();
    const nrr = findByCode(hState, "south", "NRR");
    const dch = findByCode(hState, "south", "DCH");
    const dwr = findByCode(hState, "south", "DWR");
    const lsa = findByCode(hState, "south", "LSA");
    const pal = findByCode(hState, "south", "PAL");
    const ava = findByCode(hState, "south", "AVA");

    const namesOf = (p: UnitProfile) =>
      resolveUnitInheritedWarbandRules(hState, v1_0Ruleset.catalog, p).map((r) => r.name);

    assert.ok(namesOf(nrr).includes("Fast as Lightning"));
    assert.ok(namesOf(dch).includes("Fast as Lightning"));
    assert.ok(namesOf(dch).includes("Mounting Madness"));
    assert.ok(namesOf(dwr).includes("A Wretched Chorus"));
    assert.ok(namesOf(lsa).includes("Fast as Lightning"));
    assert.ok(namesOf(lsa).includes("Feeding Frenzy"));
    assert.ok(namesOf(lsa).includes("Chosen Sons"));
    assert.ok(namesOf(pal).includes("Undead Horror"));
    assert.ok(namesOf(pal).includes("Semi-corporeal"));
    assert.ok(namesOf(pal).includes("Slow and Creeping"));
    assert.ok(namesOf(ava).includes("Preserve the Loot"));

    // Mercenary unit gets 0 inherited warband rules
    const mercProfile: UnitProfile = {
      ...structuredClone(nrr),
      keywords: [...nrr.keywords, "MERCENARY"],
    };
    assert.deepEqual(
      resolveUnitInheritedWarbandRules(hState, v1_0Ruleset.catalog, mercProfile),
      [],
      "MERCENARY models must not inherit warband rules"
    );

    // New Antioch 5F: Prussian [STS] inherits Masters of the Grenade + Frag Grenades LONG range has effectiveIgnoreLongRange === true
    const naState = getProvingGroundBench("new_antioch_5f")!.buildState();
    const sts = findByCode(naState, "south", "STS");
    const nTr3 = findByCode(naState, "north", "N_TR3");
    assert.ok(
      resolveUnitInheritedWarbandRules(naState, v1_0Ruleset.catalog, sts).some(
        (r) => r.name === "Masters of the Grenade"
      )
    );
    const stsFrag = extractUnitCombatActions(naState, v1_0Ruleset, sts.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_grenades")!;
    const fragPreview = buildCombatPreviewContext({
      state: naState,
      ruleset: v1_0Ruleset,
      attackerId: sts.id,
      action: stsFrag,
      targetUnitId: nTr3.id,
    });
    assert.equal(fragPreview?.legality.legal, true);
    assert.equal(fragPreview?.legality.isLongRange, true);
    assert.equal(fragPreview?.effectiveIgnoreLongRange, true);

    // Prussian [HPT] Tank-Splitter Sword Melt Armour active vs armoured [N_ARM], inactive vs unarmoured [N_UNARM]
    const hpt = findByCode(naState, "south", "HPT");
    const nArm = findByCode(naState, "north", "N_ARM");
    const nUnarm = findByCode(naState, "north", "N_UNARM");
    const meleeState = structuredClone(naState);
    meleeState.units[hpt.id] = { ...meleeState.units[hpt.id]!, x: 15.0, y: 18.8, z: 0 };
    const tsSword = extractUnitCombatActions(meleeState, v1_0Ruleset, hpt.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_tanksplittersword")!;
    const vsArm = buildCombatPreviewContext({
      state: meleeState,
      ruleset: v1_0Ruleset,
      attackerId: hpt.id,
      action: tsSword,
      targetUnitId: nArm.id,
    });
    const vsUnarm = buildCombatPreviewContext({
      state: meleeState,
      ruleset: v1_0Ruleset,
      attackerId: hpt.id,
      action: tsSword,
      targetUnitId: nUnarm.id,
    });
    assert.equal(vsArm?.targetDefense?.meltArmourActive, true);
    assert.equal(vsUnarm?.targetDefense?.meltArmourActive, false);

    // Blank sandbox boot invariant preserved
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
  });
});
