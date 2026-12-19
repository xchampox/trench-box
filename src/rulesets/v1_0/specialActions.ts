import {
  computeActionOdds,
  computeInjuryOdds,
} from "../../engine/diceOdds";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  roundCoord,
} from "../../engine/geometry";
import type {
  MatchState,
  RulesetConstants,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  collectUnitTraitTokens,
  countActivationActionsTaken,
  getFriendlyTortureTargets,
  unitHasChthonicVessel,
  unitHasSlothful,
  unitHasTortureInstrument,
} from "./activationRules";
import {
  resolveDefenderArmourSplit,
  unitHasStandfastArmour,
} from "./combatRules";
import {
  checkHideOrFadeTerrainEligibility,
  checkSharkToothBloodFrenzyEligibility,
  computePriceOfGreedInjuryDiceBonus,
  evaluateBlasphemousStaffRollBonus,
  findOpposingBarbedWireBanshee,
  findOpposingUnholyHymnsBearer,
  unitHasFadeAction,
  unitHasHideAction,
  unitHasPriceOfGreedAction,
  unitHasSharkToothTalisman,
  type HereticSpecialActionId,
} from "./factions/hereticLegionPassives";
import {
  evaluateNewAntiochSpecialActionRollBonus,
  unitHasAriseAndBeHealedAction,
  unitHasAwaySerpentsAction,
  unitHasBlessedPsalmAction,
  unitHasFortifyAction,
  unitHasGodIsWithUsAction,
  unitHasMediKit,
  unitHasSniperAimAction,
  unitHasSupremePontiffsCrucifix,
  type NewAntiochSpecialActionId,
} from "./factions/newAntiochPassives";
import {
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";

export type UnitSpecialActionKey =
  | "torture"
  | "break_vessel"
  | NewAntiochSpecialActionId
  | HereticSpecialActionId;

export interface SpecialActionTargetCandidate {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
  isSelf: boolean;
  isDown: boolean;
  blood: number;
  infection: number;
  blessing: number;
  armourFlat: number;
}

export interface UnitSpecialActionOption {
  actionId: UnitSpecialActionKey;
  dispatchKind: "combat_torture" | "break_vessel" | "unit_special_action";
  name: string;
  shortLabel: string;
  dropdownLabel: string;
  summary: string;
  targetKind: "self" | "friendly" | "friendly_self" | "friendly_other" | "enemy";
  rangeInches: number | null;
  requiresLoS: boolean;
  requiresRoll: boolean;
  isRisky: boolean;
  baseDiceMod: number;
  modifierBadges: string[];
  usedThisActivation: boolean;
  enabled: boolean;
  lockReason: string | null;
  legalTargets: SpecialActionTargetCandidate[];
  supportsTreatMode?: boolean;
  supportsManualD3?: boolean;
  supportsInjuryRoll?: boolean;
}

export interface SpecialActionRollPreview {
  effectiveDiceMod: number;
  requiresRoll: boolean;
  isRisky: boolean;
  autoPassByCharm: boolean;
  hitProb: number;
  critProb: number;
  riskyEndProb: number;
  modifierBadges: string[];
  priceOfGreedInjury: {
    targetCode: string;
    armourFlat: number;
    normalBonusDice: number;
    critBonusDice: number;
    minorHitProb: number;
    downProb: number;
    outOfActionProb: number;
  } | null;
}

function findUnitProfileInState(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function measureUnitGap3D(
  pA: UnitProfile,
  uA: UnitState,
  pB: UnitProfile,
  uB: UnitState
): number {
  if (pA.id === pB.id) return 0;
  const g2 = measureBaseEdgeGap2D(
    { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
    { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }
  ).gap2D;
  return roundCoord(measureBaseEdgeGap3D(g2, uA.z, uB.z));
}

function collectTargetCandidates(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  actorProfile: UnitProfile;
  actorState: UnitState;
  sideFilter: "friendly" | "enemy";
  includeSelf: boolean;
  maxRangeInches: number | null;
  requiresLoS?: boolean;
}): SpecialActionTargetCandidate[] {
  const {
    state,
    ruleset,
    actorProfile,
    actorState,
    sideFilter,
    includeSelf,
    maxRangeInches,
    requiresLoS = false,
  } = input;
  const targetSide =
    sideFilter === "friendly"
      ? actorProfile.side
      : actorProfile.side === "south"
      ? "north"
      : "south";
  const unitOccluders = requiresLoS
    ? collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags, [
        actorProfile.id,
      ])
    : [];

  const out: SpecialActionTargetCandidate[] = [];
  for (const tp of state.rosters[targetSide].profiles) {
    const isSelf = tp.id === actorProfile.id;
    if (isSelf && !includeSelf) continue;
    const tu = state.units[tp.id];
    if (!tu || isUnitNonBlocking(tu, ruleset.statusFlags)) continue;
    const gap = measureUnitGap3D(actorProfile, actorState, tp, tu);
    if (maxRangeInches !== null && gap > maxRangeInches + 1e-4) continue;
    if (requiresLoS && !isSelf) {
      const los = computeLoS25D({
        observerProfile: actorProfile,
        observerState: actorState,
        targetProfile: tp,
        targetState: tu,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        unitOccluders,
      });
      if (los.status === "BLOCKED") continue;
    }
    const armourSplit = resolveDefenderArmourSplit(state, ruleset, tp);
    const armourFlat = Math.max(
      ruleset.dice.armourCap,
      armourSplit.totalArmourBeforeIgnore
    );
    out.push({
      unitId: tp.id,
      code: tp.code,
      name: tp.name,
      gapInches: gap,
      isSelf,
      isDown: tu.flags.includes("down"),
      blood: tu.markers.blood ?? 0,
      infection: tu.markers.infection ?? 0,
      blessing: tu.markers.blessing ?? 0,
      armourFlat,
    });
  }

  out.sort((a, b) => a.gapInches - b.gapInches || a.code.localeCompare(b.code));
  return out;
}

/**
 * Discovers all unit-owned scripted special `ACTION`s for `unitId` (Court `Torture ACTION` &
 * `Chthonic Vessel`, New Antioch / Prussia / Papal / Abyssinia / Éire `Aim`, `Fortify`,
 * `God is With Us!`, `Arise and be Healed!`, `Blessed Psalm`, `Away Serpents!`, `Treat`,
 * and Heretic / Naval Raider `Hide`, `Fade`, `Price of Greed`, `Blood Frenzy`), returning
 * both currently-available and temporarily-locked/spent actions with clear lock reasons.
 */
export function extractUnitSpecialActions(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): UnitSpecialActionOption[] {
  const profile = findUnitProfileInState(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return [];

  const { catalog } = ruleset;
  const act =
    state.activeActivation && state.activeActivation.unitId === unitId
      ? state.activeActivation
      : null;
  const override = Boolean(act?.refereeOverride);
  const actEnded = Boolean(
    act && (act.dashFailedEndPending || act.reloadEndPending)
  );
  const actEndedReason = act?.reloadEndPending
    ? "Reload completed — Activation has ended."
    : "Failed Risky roll — Activation has ended.";
  const isSlothful = unitHasSlothful(state, catalog, profile);
  const actionsTaken = act ? countActivationActionsTaken(act) : 0;
  const slothfulCapReached = Boolean(act && isSlothful && actionsTaken >= 2);
  const slothfulCapReason =
    "Slothful: Yoke Fiend cannot take more than 2 ACTIONS per Activation.";

  const staffBonus = evaluateBlasphemousStaffRollBonus(
    profile,
    catalog,
    "special_action"
  );
  const hymnsPen = findOpposingUnholyHymnsBearer(state, ruleset, profile.id)
    ? -1
    : 0;
  const shellShockPen = u.flags.includes("shell_shocked") ? -1 : 0;
  const downPen = u.flags.includes("down") ? -1 : 0;

  const computeCommonRollContext = (
    baseMod: number,
    baseBadges: string[],
    requiresRoll: boolean
  ): { diceMod: number; badges: string[] } => {
    if (!requiresRoll) {
      return { diceMod: 0, badges: [...baseBadges] };
    }
    const badges = [...baseBadges];
    let mod = baseMod;
    if (staffBonus.diceMod !== 0) {
      mod += staffBonus.diceMod;
      badges.push(`Blasphemous Staff +${staffBonus.diceMod}D`);
    }
    if (hymnsPen !== 0) {
      mod += hymnsPen;
      badges.push("Unholy Hymns -1D");
    }
    if (shellShockPen !== 0) {
      mod += shellShockPen;
      badges.push("Shell-Shocked -1D");
    }
    if (downPen !== 0) {
      mod += downPen;
      badges.push("Down -1D");
    }
    return { diceMod: mod, badges };
  };

  const out: UnitSpecialActionOption[] = [];

  const isSpecialActionUsed = (key: string): boolean =>
    Boolean(act?.appliedTriggers.includes(`special_action:${key}`));

  // 1. Court: Torture ACTION (Torture Instrument — distinct named ACTION, does NOT consume Fight)
  if (unitHasTortureInstrument(profile, catalog)) {
    const used =
      isSpecialActionUsed("torture") ||
      Boolean(act?.fightWeaponsUsed?.includes("torture"));
    const friendlyTargets = getFriendlyTortureTargets(state, ruleset, unitId);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Torture ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (friendlyTargets.length === 0) {
        enabled = false;
        lockReason = 'No live friendly non-DEMONIC model within ≤1".';
      }
    }
    const candidates: SpecialActionTargetCandidate[] = friendlyTargets
      .map((t) => {
        const tp = findUnitProfileInState(state, t.unitId);
        const tu = state.units[t.unitId];
        if (!tp || !tu) return null;
        return {
          unitId: tp.id,
          code: tp.code,
          name: tp.name,
          gapInches: t.gap3D,
          isSelf: false,
          isDown: tu.flags.includes("down"),
          blood: tu.markers.blood ?? 0,
          infection: tu.markers.infection ?? 0,
          blessing: tu.markers.blessing ?? 0,
          armourFlat: 0,
        };
      })
      .filter((x): x is SpecialActionTargetCandidate => x !== null);

    out.push({
      actionId: "torture",
      dispatchKind: "combat_torture",
      name: "Torture",
      shortLabel: "Torture Instrument",
      dropdownLabel: "[ACTION] Torture (Torture Instrument)",
      summary: 'Friendly non-DEMONIC ≤1" → +1 Sin & Down (distinct from Fight)',
      targetKind: "friendly_other",
      rangeInches: 1,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ['Friendly non-DEMONIC ≤1"'],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: candidates,
    });
  }

  // 2. Court: Chthonic Vessel (Break Vessel for +2 Sin)
  const ownsChthonicVessel = (profile.loadout?.equipment ?? []).some(
    (e) =>
      e.id.toLowerCase() === "eq_chthonicvessel" ||
      /chthonic\s+vessel/i.test(e.name)
  );
  if (ownsChthonicVessel) {
    const available = unitHasChthonicVessel(profile, u, catalog);
    const used = u.flags.includes("chthonic_vessel_spent");
    let enabled = available && !actEnded;
    let lockReason: string | null = null;
    if (actEnded) {
      lockReason = actEndedReason;
    } else if (used || !available) {
      enabled = false;
      lockReason = "Chthonic Vessel already broken this game.";
    }
    out.push({
      actionId: "break_vessel",
      dispatchKind: "break_vessel",
      name: "Break Chthonic Vessel",
      shortLabel: "Chthonic Vessel",
      dropdownLabel: "[ACTION] Break Chthonic Vessel (+2 Sin)",
      summary: "Consumable: Shatter vessel to gain +2 Sin on this model.",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["+2 Sin (Consumable)"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  // Helper for New Antioch / Prussia / Papal / Abyssinia / Éire special actions
  const pushNewAntiochAction = (spec: {
    actionId: NewAntiochSpecialActionId;
    name: string;
    shortLabel: string;
    summary: string;
    targetKind: UnitSpecialActionOption["targetKind"];
    rangeInches: number | null;
    requiresLoS?: boolean;
    legalTargets?: SpecialActionTargetCandidate[];
    extraLockReason?: string | null;
    supportsTreatMode?: boolean;
    supportsManualD3?: boolean;
  }) => {
    const used = isSpecialActionUsed(spec.actionId);
    const bonus = evaluateNewAntiochSpecialActionRollBonus({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      actionId: spec.actionId,
      targetProfile:
        spec.legalTargets && spec.legalTargets.length > 0
          ? findUnitProfileInState(state, spec.legalTargets[0].unitId) ?? null
          : null,
    });
    const rollCtx = computeCommonRollContext(
      bonus.diceMod,
      bonus.badges,
      bonus.requiresRoll
    );
    const legalTargets = spec.legalTargets ?? [];

    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = `${spec.name} already taken this Activation.`;
    } else if (slothfulCapReached && !override) {
      enabled = false;
      lockReason = slothfulCapReason;
    } else if (spec.extraLockReason) {
      enabled = false;
      lockReason = spec.extraLockReason;
    } else if (spec.targetKind !== "self" && legalTargets.length === 0) {
      enabled = false;
      lockReason =
        spec.rangeInches !== null
          ? `No legal target within ${spec.rangeInches}".`
          : "No legal target available.";
    }

    out.push({
      actionId: spec.actionId,
      dispatchKind: "unit_special_action",
      name: spec.name,
      shortLabel: spec.shortLabel,
      dropdownLabel: `[ACTION] ${spec.name}`,
      summary: spec.summary,
      targetKind: spec.targetKind,
      rangeInches: spec.rangeInches,
      requiresLoS: Boolean(spec.requiresLoS),
      requiresRoll: bonus.requiresRoll,
      isRisky: bonus.isRisky,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets,
      supportsTreatMode: spec.supportsTreatMode,
      supportsManualD3: spec.supportsManualD3,
    });
  };

  // 3. New Antioch / Prussia / Papal / Abyssinia / Éire Special ACTIONs (5F)
  if (unitHasSniperAimAction(profile, catalog)) {
    pushNewAntiochAction({
      actionId: "aim",
      name: "Aim ACTION",
      shortLabel: "Aim",
      summary: "+2 DICE to Ranged Attack Success Rolls for rest of Activation.",
      targetKind: "self",
      rangeInches: null,
    });
  }

  if (unitHasFortifyAction(profile, catalog)) {
    pushNewAntiochAction({
      actionId: "fortify",
      name: "Fortify ACTION",
      shortLabel: "Fortify",
      summary: "Counts as in COVER until this model moves.",
      targetKind: "self",
      rangeInches: null,
    });
  }

  if (unitHasGodIsWithUsAction(state, catalog, profile)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 6,
    });
    pushNewAntiochAction({
      actionId: "god_is_with_us",
      name: "God is With Us! ACTION",
      shortLabel: "God is With Us!",
      summary: 'Place +1 BLESSING MARKER on self or friendly model within 6".',
      targetKind: "friendly_self",
      rangeInches: 6,
      legalTargets: targets,
    });
  }

  if (unitHasAriseAndBeHealedAction(state, catalog, profile)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 3,
    });
    pushNewAntiochAction({
      actionId: "arise_and_be_healed",
      name: "Arise and be Healed! ACTION",
      shortLabel: "Arise & Heal",
      summary: 'Stand up self/ally within 3" and remove D3 Infection/Blood.',
      targetKind: "friendly_self",
      rangeInches: 3,
      legalTargets: targets,
      supportsManualD3: true,
    });
  }

  if (unitHasBlessedPsalmAction(state, catalog, profile)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: false,
      maxRangeInches: null,
    });
    const extraLock =
      (u.markers.blessing ?? 0) < 1
        ? "Requires at least 1 BLESSING MARKER on this model."
        : null;
    pushNewAntiochAction({
      actionId: "blessed_psalm",
      name: "Blessed Psalm ACTION",
      shortLabel: "Blessed Psalm",
      summary: "Transfer 1 BLESSING MARKER from this model to another ally.",
      targetKind: "friendly_other",
      rangeInches: null,
      legalTargets: targets,
      extraLockReason: extraLock,
    });
  }

  if (unitHasAwaySerpentsAction(state, catalog, profile)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 12,
    });
    pushNewAntiochAction({
      actionId: "away_serpents",
      name: "Away Serpents! ACTION",
      shortLabel: "Away Serpents!",
      summary: 'Knock an enemy model within 12" Down (RISKY).',
      targetKind: "enemy",
      rangeInches: 12,
      legalTargets: targets,
    });
  }

  if (unitHasMediKit(profile, catalog)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 1,
    });
    pushNewAntiochAction({
      actionId: "treat",
      name: "Treat ACTION (Medi-kit)",
      shortLabel: "Treat (Medi-kit)",
      summary: 'Remove 1 Blood or stand up a Down ally within 1".',
      targetKind: "friendly_self",
      rangeInches: 1,
      legalTargets: targets,
      supportsTreatMode: true,
    });
  }

  // 4. Heretic Legions & Naval Raiders Special ACTIONs (5H)
  if (unitHasHideAction(profile, catalog)) {
    const used = isSpecialActionUsed("hide");
    const elig = checkHideOrFadeTerrainEligibility(
      state,
      catalog,
      profile,
      u,
      "hide"
    );
    const rollCtx = computeCommonRollContext(1, ["Hide +1D"], true);
    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = "Hide ACTION already taken this Activation.";
    } else if (!elig.eligible) {
      enabled = false;
      lockReason = elig.reason ?? 'Requires touching terrain >= 0.5" tall.';
    }
    out.push({
      actionId: "hide",
      dispatchKind: "unit_special_action",
      name: "Hide ACTION",
      shortLabel: "Hide",
      dropdownLabel: "[ACTION] Hide (+1D, RISKY)",
      summary: "Become Hidden from direct Ranged/Charge targeting (+1D, RISKY).",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  if (unitHasFadeAction(profile, catalog)) {
    const used = isSpecialActionUsed("fade");
    const elig = checkHideOrFadeTerrainEligibility(
      state,
      catalog,
      profile,
      u,
      "fade"
    );
    const rollCtx = computeCommonRollContext(1, ["Fade +1D"], true);
    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = "Fade ACTION already taken this Activation.";
    } else if (!elig.eligible) {
      enabled = false;
      lockReason =
        elig.reason ?? 'Requires touching Water or >= 0.5" Cover terrain.';
    }
    out.push({
      actionId: "fade",
      dispatchKind: "unit_special_action",
      name: "Fade ACTION",
      shortLabel: "Fade",
      dropdownLabel: "[ACTION] Fade (+1D, RISKY)",
      summary: "Become Hidden in Water or Cover terrain (+1D, RISKY).",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  if (unitHasPriceOfGreedAction(state, catalog, profile)) {
    const used = isSpecialActionUsed("price_of_greed");
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 12,
      requiresLoS: true,
    });
    const rollCtx = computeCommonRollContext(
      0,
      ["Price of Greed (RISKY)"],
      true
    );
    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = "Price of Greed ACTION already taken this Activation.";
    } else if (targets.length === 0) {
      enabled = false;
      lockReason = 'No live enemy model within 12" and Line of Sight.';
    }
    out.push({
      actionId: "price_of_greed",
      dispatchKind: "unit_special_action",
      name: "Price of Greed ACTION",
      shortLabel: "Price of Greed",
      dropdownLabel: "[ACTION] Price of Greed (RISKY)",
      summary:
        'Enemy ≤12" & LoS: Injury Roll with +|Armour| InjD (+1D extra on Crit).',
      targetKind: "enemy",
      rangeInches: 12,
      requiresLoS: true,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
      supportsInjuryRoll: true,
    });
  }

  if (unitHasSharkToothTalisman(profile, catalog)) {
    const used =
      isSpecialActionUsed("blood_frenzy") ||
      u.flags.includes("shark_tooth_spent");
    const elig = checkSharkToothBloodFrenzyEligibility(state, ruleset, unitId);
    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = "Shark Tooth Talisman already spent.";
    } else if (!elig.eligible) {
      enabled = false;
      lockReason = elig.reason ?? "No Bloodied model in range.";
    }
    out.push({
      actionId: "blood_frenzy",
      dispatchKind: "unit_special_action",
      name: "Blood Frenzy (Shark Tooth)",
      shortLabel: "Blood Frenzy",
      dropdownLabel: "[ACTION] Blood Frenzy (Shark Tooth Talisman)",
      summary: "Consumable (No Roll): +1D Melee Attacks for rest of Activation.",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["+1D Melee (No Roll)"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  return out;
}

/**
 * Computes exact live Success / Crit / Risky-End / Injury odds for a selected special `ACTION`.
 */
export function previewUnitSpecialActionRoll(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  option: UnitSpecialActionOption;
  targetUnitId?: string | null;
  attackerBlessingSpent?: number;
  attackerBloodSpentByOpponent?: number;
  manualActionDiceMod?: number;
}): SpecialActionRollPreview {
  const {
    state,
    ruleset,
    unitId,
    option,
    targetUnitId,
    attackerBlessingSpent = 0,
    attackerBloodSpentByOpponent = 0,
    manualActionDiceMod = 0,
  } = input;
  const profile = findUnitProfileInState(state, unitId);
  const u = state.units[unitId];
  const act =
    state.activeActivation && state.activeActivation.unitId === unitId
      ? state.activeActivation
      : null;

  if (!option.requiresRoll || !profile || !u) {
    return {
      effectiveDiceMod: 0,
      requiresRoll: false,
      isRisky: false,
      autoPassByCharm: false,
      hitProb: 1,
      critProb: 0,
      riskyEndProb: 0,
      modifierBadges: [...option.modifierBadges],
      priceOfGreedInjury: null,
    };
  }

  // Re-evaluate target-sensitive bonus (e.g. Away Serpents +1D vs 50mm+ or Treat Holy Water)
  let baseDiceMod = option.baseDiceMod;
  let badges = [...option.modifierBadges];
  const targetP = targetUnitId
    ? findUnitProfileInState(state, targetUnitId)
    : undefined;
  const targetU = targetP ? state.units[targetP.id] : undefined;

  if (
    option.dispatchKind === "unit_special_action" &&
    option.actionId !== "hide" &&
    option.actionId !== "fade" &&
    option.actionId !== "price_of_greed" &&
    option.actionId !== "blood_frenzy" &&
    option.actionId !== "torture" &&
    option.actionId !== "break_vessel"
  ) {
    const bonus = evaluateNewAntiochSpecialActionRollBonus({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      actionId: option.actionId,
      targetProfile: targetP ?? null,
    });
    const staffBonus = evaluateBlasphemousStaffRollBonus(
      profile,
      ruleset.catalog,
      "special_action"
    );
    const hymnsPen = findOpposingUnholyHymnsBearer(state, ruleset, profile.id)
      ? -1
      : 0;
    const shellShockPen = u.flags.includes("shell_shocked") ? -1 : 0;
    const downPen = u.flags.includes("down") ? -1 : 0;
    baseDiceMod =
      bonus.diceMod +
      staffBonus.diceMod +
      hymnsPen +
      shellShockPen +
      downPen;
    badges = [...bonus.badges];
    if (staffBonus.diceMod !== 0) badges.push(`Blasphemous Staff +${staffBonus.diceMod}D`);
    if (hymnsPen !== 0) badges.push("Unholy Hymns -1D");
    if (shellShockPen !== 0) badges.push("Shell-Shocked -1D");
    if (downPen !== 0) badges.push("Down -1D");
  }

  const bless = Math.max(
    0,
    Math.min(u.markers.blessing ?? 0, Math.round(attackerBlessingSpent))
  );
  const oppBlood = Math.max(
    0,
    Math.min(u.markers.blood ?? 0, Math.round(attackerBloodSpentByOpponent))
  );
  const effectiveDiceMod =
    baseDiceMod + bless - oppBlood + Math.round(manualActionDiceMod);

  const autoPassByCharm = Boolean(act?.charmOfAcediaPending);
  const suppressRiskyEnd = unitHasSupremePontiffsCrucifix(
    profile,
    ruleset.catalog
  );

  const actOdds = computeActionOdds({
    rulesetDice: ruleset.dice,
    diceMod: effectiveDiceMod,
    autoSuccess: autoPassByCharm,
    isRisky: option.isRisky && !suppressRiskyEnd,
  });

  let priceOfGreedInjury: SpecialActionRollPreview["priceOfGreedInjury"] = null;
  if (option.actionId === "price_of_greed" && targetP && targetU) {
    const armourSplit = resolveDefenderArmourSplit(state, ruleset, targetP);
    const armourFlat = Math.max(
      ruleset.dice.armourCap,
      armourSplit.totalArmourBeforeIgnore
    );
    const normalBonusDice = computePriceOfGreedInjuryDiceBonus(armourFlat, false);
    const critBonusDice = computePriceOfGreedInjuryDiceBonus(armourFlat, true);
    const bansheeBonus = findOpposingBarbedWireBanshee(
      state,
      ruleset,
      targetP,
      targetU
    )
      ? 1
      : 0;
    const tFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, targetP);
    const tKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      tFid,
      targetP
    );
    const tTokens = collectUnitTraitTokens(
      targetP,
      ruleset.catalog,
      tFid ?? undefined
    );
    const commonInj = {
      rulesetDice: ruleset.dice,
      keepCount: 2 as const,
      netFlatMod: armourFlat,
      targetIsAlreadyDown: targetU.flags.includes("down"),
      targetIsGolem: tKws.has("GOLEM"),
      targetHasUnspentTough:
        tKws.has("TOUGH") && !targetU.flags.includes("tough_spent"),
      targetHasStandfast: unitHasStandfastArmour(tTokens),
      targetInSoporificSmog: false,
      naamahriteMinorAsNoEffect: false,
      oracleBeastCloakUsed: false,
    };
    const normInj = computeInjuryOdds({
      ...commonInj,
      injuryDiceMod: normalBonusDice + bansheeBonus,
    });
    const critInj = computeInjuryOdds({
      ...commonInj,
      injuryDiceMod: critBonusDice + bansheeBonus,
    });
    priceOfGreedInjury = {
      targetCode: targetP.code,
      armourFlat,
      normalBonusDice,
      critBonusDice,
      minorHitProb:
        actOdds.normalHitProb * normInj.minorHitProb +
        actOdds.critProb * critInj.minorHitProb,
      downProb:
        actOdds.normalHitProb * normInj.downProb +
        actOdds.critProb * critInj.downProb,
      outOfActionProb:
        actOdds.normalHitProb * normInj.outOfActionProb +
        actOdds.critProb * critInj.outOfActionProb,
    };
  }

  return {
    effectiveDiceMod,
    requiresRoll: true,
    isRisky: option.isRisky,
    autoPassByCharm,
    hitProb: actOdds.hitProb,
    critProb: actOdds.critProb,
    riskyEndProb: actOdds.riskyEndActivationProb,
    modifierBadges: badges,
    priceOfGreedInjury,
  };
}
