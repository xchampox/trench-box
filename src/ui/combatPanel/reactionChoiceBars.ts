import { getBloodbathMarkerCost, getInjuryKeepCount } from "../../engine/combat";
import { computeInjuryOdds, formatOddsPercent } from "../../engine/diceOdds";
import { isUnitNonBlocking } from "../../engine/geometry";
import type { EngineStore } from "../../engine/state";
import type { MatchState } from "../../engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildTargetDefenseProfile,
  clampOverindulgenceEnemyBloodSpend,
  collectUnitTraitTokens,
  computeUnitWeregildAndStats,
  evaluateScatterRing,
  evaluateUnitStuntModifiers,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  formatBloodbathMixLabel,
  getBlackGrailBloodbathDiscount,
  getEligibleSinDonors,
  getOpponentSpendableSuccessRollPools,
  getPendingCombatPreInjury,
  getPendingRetreatFreeStrike,
  getSpecialActionDisplayName,
  getTargetInjuryMarkerPool,
  resolveEffectiveUnitMoveCharacteristic,
  resolveSideController,
  resolveUnitEffectiveFactionId,
  selectBestFreeStrikeAction,
  sideHasOverindulgence,
  unitHasGures,
  type CombatAttackToggles,
  type CombatPreviewContext,
  type KnightlyCodePostDamageChoice,
  type PendingCombatLedgeFallPayload,
  type PendingCombatPostDamagePayload,
  type PendingCombatPreInjuryPayload,
  type PendingCombatScatterPayload,
  type PendingRetreatFreeStrikeInfo,
  type PendingSpecialActionChoice,
  type PerTargetInjuryModifiers,
  type SpecialChoiceOptionId,
} from "../../rulesets/v1_0";
import {
  buildStep2InjuryModifierChips,
  renderModifierChipsHtml,
  type ModifierChip,
} from "../combatModifierChips";
import {
  bindSinDonorChipEvents,
  isSinAllocationComplete,
  reconcileSinDonorQueue,
  renderSinDonorChipsHtml,
  seedFrontlineSinQueue,
  type SinDonorQueueState,
} from "../sinDonorChips";
import type {
  XcomStep2HoverSnapshot,
  XcomStep2TargetCardEntry,
} from "../xcomHoverCard";
import { clearSpecialActionsSelection, type SpecialActionsBarState } from "./specialActionsBar";
import {
  bindMultiTargetScrollCue,
  escapeHtml,
  parseManualDiceCsv,
  readInputBoundAttr,
  renderDarkStepperHtml,
  renderMultiTargetScrollSectionHtml,
  stepDarkStepperValue,
  type CombatPanelCallbacks,
} from "./types";

export interface Step2PreInjuryState {
  reactionId: string;
  useBloodMagic: boolean;
  bloodMagicSinAlloc: Record<string, number>;
  bloodMagicSinQueue: SinDonorQueueState;
  bloodMagicSeeded: boolean;
  bowOfLetheMode: "injury_dice" | "ignore_armour";
  useSurgicalStrike: boolean;
  useVileFerment: boolean;
  perTargetModifiers: Record<string, PerTargetInjuryModifiers>;
  showManualInjury: boolean;
  manualInjuryCsv: string;
}

export function createStep2PreInjuryState(): Step2PreInjuryState {
  return {
    reactionId: "",
    useBloodMagic: false,
    bloodMagicSinAlloc: {},
    bloodMagicSinQueue: { donorOrder: [], autoFilledCount: 0 },
    bloodMagicSeeded: false,
    bowOfLetheMode: "injury_dice",
    useSurgicalStrike: false,
    useVileFerment: false,
    perTargetModifiers: {},
    showManualInjury: false,
    manualInjuryCsv: "",
  };
}

export function resetStep2Transient(s2: Step2PreInjuryState): void {
  s2.reactionId = "";
  s2.useBloodMagic = false;
  s2.bloodMagicSinAlloc = {};
  s2.bloodMagicSinQueue = { donorOrder: [], autoFilledCount: 0 };
  s2.bloodMagicSeeded = false;
  s2.bowOfLetheMode = "injury_dice";
  s2.useSurgicalStrike = false;
  s2.useVileFerment = false;
  s2.perTargetModifiers = {};
  s2.showManualInjury = false;
  s2.manualInjuryCsv = "";
}

export interface LedgeFallState {
  reactionKey: string;
  blessSpent: number;
  bloodSpent: number;
  infectSpent: number;
  showManual: boolean;
  manualActionCsv: string;
  manualFallInjCsv: string;
}

export function createLedgeFallState(): LedgeFallState {
  return {
    reactionKey: "",
    blessSpent: 0,
    bloodSpent: 0,
    infectSpent: 0,
    showManual: false,
    manualActionCsv: "",
    manualFallInjCsv: "",
  };
}

export interface RetreatFreeStrikeState {
  key: string;
  strikerBless: number;
  strikerBlood: number;
  strikerInfect: number;
  manualActD: number;
  targetBlood: number;
  targetInfect: number;
  targetBless: number;
  useBloodbath: boolean;
  manualInjD: number;
  manualFlat: number;
  showManual: boolean;
  manualActCsv: string;
  manualInjCsv: string;
}

export function createRetreatFreeStrikeState(): RetreatFreeStrikeState {
  return {
    key: "",
    strikerBless: 0,
    strikerBlood: 0,
    strikerInfect: 0,
    manualActD: 0,
    targetBlood: 0,
    targetInfect: 0,
    targetBless: 0,
    useBloodbath: false,
    manualInjD: 0,
    manualFlat: 0,
    showManual: false,
    manualActCsv: "",
    manualInjCsv: "",
  };
}

export function resetRetreatFsModifiers(rfs: RetreatFreeStrikeState): void {
  rfs.strikerBless = 0;
  rfs.strikerBlood = 0;
  rfs.strikerInfect = 0;
  rfs.manualActD = 0;
  rfs.targetBlood = 0;
  rfs.targetInfect = 0;
  rfs.targetBless = 0;
  rfs.useBloodbath = false;
  rfs.manualInjD = 0;
  rfs.manualFlat = 0;
  rfs.showManual = false;
  rfs.manualActCsv = "";
  rfs.manualInjCsv = "";
}

export interface PostRollChoiceState {
  d3AllocReactionId: string;
  d3AllocStandUp: boolean;
  d3AllocBlood: number;
  d3AllocInfect: number;
  tradeAllocReactionId: string;
  tradeAllocSelfCount: number;
  postRollChoiceReactionKey: string;
  postRollSelectedChoiceId: string;
}

export function createPostRollChoiceState(): PostRollChoiceState {
  return {
    d3AllocReactionId: "",
    d3AllocStandUp: false,
    d3AllocBlood: 0,
    d3AllocInfect: 0,
    tradeAllocReactionId: "",
    tradeAllocSelfCount: 0,
    postRollChoiceReactionKey: "",
    postRollSelectedChoiceId: "",
  };
}

export interface DeckSyncRef {
  activeDeckUnitId: string | null;
  lastAffectedTargetIds: string[];
}

export function renderPendingScatterBar(
  ctx: {
    panelEl: HTMLDivElement;
    store: EngineStore;
    handleResolveScatter: (
      mode: "point" | "auto_pick" | "no_legal_miss",
      angleDeg?: number
    ) => void;
  },
  state: MatchState,
  pending: {
    reactionId: string;
    awaitingSide: "south" | "north";
    payload: PendingCombatScatterPayload;
  }
): void {
  const { panelEl, store, handleResolveScatter } = ctx;
  const ruleset = store.getRuleset();
  const p = pending.payload;
  const fin = p.finalization;
  const ring = evaluateScatterRing({
    state,
    ruleset,
    attackerSide: fin.attackerSide,
    originPoint: p.originPoint,
    originalTargetUnitId: p.originalTargetUnitId,
    distanceInches: p.scatterDistanceInches,
    blastRadiusInches: p.blastRadiusInches,
    blastIgnoresLoS: p.blastIgnoresLoS,
  });
  const oppName = state.rosters[pending.awaitingSide].name || pending.awaitingSide;
  const attacker = store.findUnitProfile(fin.attackerId);

  panelEl.classList.remove("hidden");
  panelEl.classList.add("is-bottom-bar");
  panelEl.innerHTML = `
      <div class="cbt-scatter-bar" data-pending-combat-step="combat_scatter">
        <span class="cbt-step-badge is-scatter">💥 SCATTER • Rolled ${
          fin.actionKeptSum
        } → ${p.scatterDistanceInches}"</span>
        <span class="cbt-bar-status-pill is-info">${escapeHtml(
          attacker ? `[${attacker.code}] ${fin.shortLabel}` : fin.shortLabel
        )}</span>
        <span class="cbt-bar-status-pill ${
          ring.hasAnyLegalAngle ? "is-good" : "is-warn"
        }">${
          ring.hasAnyLegalAngle
            ? `${escapeHtml(oppName)}: click legal green arc on ${
                p.scatterDistanceInches
              }" ring`
            : `0 legal LoS points on ${p.scatterDistanceInches}" ring`
        }</span>
        <div class="cbt-bar-actions-right">
          <button
            type="button"
            id="cbt-scatter-autopick-btn"
            class="action-btn compact-btn"
            ${!ring.hasAnyLegalAngle ? "disabled" : ""}
            title="${
              ring.hasAnyLegalAngle
                ? "Automatically choose an opponent-favorable legal scatter angle"
                : "No legal LoS scatter angle exists"
            }"
          >🎯 Auto-Pick</button>
          <button
            type="button"
            id="cbt-scatter-miss-btn"
            class="${
              ring.hasAnyLegalAngle
                ? "mini-btn"
                : "action-btn dice-roll-btn compact-btn"
            }"
            ${ring.hasAnyLegalAngle ? "disabled" : ""}
            title="${
              ring.hasAnyLegalAngle
                ? 'Disabled: at least 1 legal LoS angle exists on the scatter ring (Rulebook p. 27)'
                : "0 legal LoS points exist — resolve Scatter as a Miss"
            }"
          >No Legal LoS Point (Miss)</button>
        </div>
      </div>
    `;

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-scatter-autopick-btn")
    ?.addEventListener("click", () => handleResolveScatter("auto_pick"));
  panelEl
    .querySelector<HTMLButtonElement>("#cbt-scatter-miss-btn")
    ?.addEventListener("click", () => handleResolveScatter("no_legal_miss"));
}

export function renderPendingPreInjuryDrawer(
  ctx: {
    panelEl: HTMLDivElement;
    store: EngineStore;
    callbacks: CombatPanelCallbacks;
    step2: Step2PreInjuryState;
    deck: DeckSyncRef;
    handleResolvePreInjury: () => void;
    rerender: () => void;
  },
  state: MatchState,
  pending: {
    reactionId: string;
    awaitingSide: "south" | "north";
    payload: PendingCombatPreInjuryPayload;
  }
): void {
  const { panelEl, store, callbacks, step2, deck, handleResolvePreInjury, rerender } = ctx;
  const ruleset = store.getRuleset();
  const p = pending.payload;
  const fin = p.finalization;

  if (step2.reactionId !== pending.reactionId) {
    resetStep2Transient(step2);
    step2.reactionId = pending.reactionId;
    step2.bowOfLetheMode = fin.toggles.bowOfLetheMode ?? "injury_dice";
    if (p.manualInjuryDiceDefault && p.manualInjuryDiceDefault.length > 0) {
      step2.showManualInjury = true;
      step2.manualInjuryCsv = p.manualInjuryDiceDefault.join(",");
    }
  }
  deck.lastAffectedTargetIds = p.hitSlots.map((h) => h.unitId);
  if (
    !deck.activeDeckUnitId ||
    !deck.lastAffectedTargetIds.includes(deck.activeDeckUnitId)
  ) {
    deck.activeDeckUnitId = deck.lastAffectedTargetIds[0] ?? null;
  }

  const attacker = store.findUnitProfile(fin.attackerId);
  const attackerState = state.units[fin.attackerId];
  const action = extractUnitCombatActions(state, ruleset, fin.attackerId, {
    freeStrikeOnly: fin.actionMode === "free_strike",
    ignoreActivationLocks: true,
    activeSequenceActionKey: fin.actionKey,
  }).find((a) => a.actionKey === fin.actionKey);

  if (!attacker || !attackerState || !action) {
    panelEl.classList.add("hidden");
    return;
  }

  const isHumanAttacker = p.attackerController === "human";
  const bmDonors =
    isHumanAttacker && p.bloodMagicAvailable
      ? getEligibleSinDonors(state, ruleset, attacker.side, attacker.id)
      : [];
  let bmSinReady = true;
  let bmSinChipsHtml = "";
  if (isHumanAttacker && step2.useBloodMagic && p.bloodMagicAvailable) {
    if (!step2.bloodMagicSeeded) {
      const seeded = seedFrontlineSinQueue(bmDonors, 1);
      step2.bloodMagicSinAlloc = seeded.allocation;
      step2.bloodMagicSinQueue = {
        donorOrder: seeded.donorOrder,
        autoFilledCount: seeded.autoFilledCount,
      };
      step2.bloodMagicSeeded = true;
    } else {
      const rec = reconcileSinDonorQueue(
        bmDonors,
        1,
        step2.bloodMagicSinAlloc,
        step2.bloodMagicSinQueue.donorOrder,
        step2.bloodMagicSinQueue.autoFilledCount
      );
      step2.bloodMagicSinAlloc = rec.allocation;
      step2.bloodMagicSinQueue = {
        donorOrder: rec.donorOrder,
        autoFilledCount: rec.autoFilledCount,
      };
    }
    bmSinReady = isSinAllocationComplete(
      bmDonors,
      1,
      step2.bloodMagicSinAlloc
    );
    bmSinChipsHtml = renderSinDonorChipsHtml({
      groupKey: "cbt-step2-bm-sin",
      donors: bmDonors,
      cost: 1,
      allocation: step2.bloodMagicSinAlloc,
      label: "Blood Magic (1 Sin)",
    });
  }

  const attackerFactionId = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    attacker
  );
  const attackerMetrics = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId: attackerFactionId,
    profile: attacker,
  });
  const attackerKws = new Set(attackerMetrics.keywords);
  const attackerTokens = collectUnitTraitTokens(
    attacker,
    ruleset.catalog,
    attackerFactionId ?? undefined
  );
  const isLongRange =
    action.isRangedAttack &&
    !action.isPistolInMelee &&
    typeof action.rangeInches === "number" &&
    fin.rangeInches > action.rangeInches * 0.5 + 1e-4;
  const impactPoint =
    p.blastOutcome?.blastCenter ??
    fin.targetPoint ??
    (fin.effectiveTargetUnitId && state.units[fin.effectiveTargetUnitId]
      ? {
          x: state.units[fin.effectiveTargetUnitId]!.x,
          y: state.units[fin.effectiveTargetUnitId]!.y,
        }
      : null);

  const effUseBloodMagic = isHumanAttacker
    ? step2.useBloodMagic && p.bloodMagicAvailable
    : p.botAutoPlan.useBloodMagic;
  const effBowMode = isHumanAttacker
    ? p.bowOfLetheAvailable
      ? step2.bowOfLetheMode
      : undefined
    : p.botAutoPlan.bowOfLetheMode;
  const effUseSurgical = isHumanAttacker
    ? step2.useSurgicalStrike && p.surgicalStrikeAvailable
    : p.botAutoPlan.useSurgicalStrike;
  const effUseVile = isHumanAttacker
    ? step2.useVileFerment && p.vileFermentAvailable
    : p.botAutoPlan.useVileFerment;

  const badgeClass =
    p.step1BadgeKind === "crit"
      ? "is-crit"
      : p.step1BadgeKind === "scatter"
      ? "is-scatter"
      : p.step1BadgeKind === "fumble"
      ? "is-fumble"
      : "is-hit";

  const abilitiesRowButtons = isHumanAttacker
    ? [
        p.bloodMagicAvailable
          ? `<button type="button" id="cbt-step2-bm" class="mini-chip ${
              step2.useBloodMagic ? "active" : ""
            }" title="Spend 1 Sin to add +1 INJURY DICE to all Injury Rolls for this attack">🩸 Blood Magic (1 Sin)</button>`
          : "",
        p.bowOfLetheAvailable
          ? `<div class="segmented-group" role="group" aria-label="Fell Arrows Mode">
                <button type="button" class="seg-btn ${
                  step2.bowOfLetheMode === "injury_dice" ? "active" : ""
                }" data-step2-bow="injury_dice" title="Fell Arrows: +2 INJURY DICE">🏹 +2 InjD</button>
                <button type="button" class="seg-btn ${
                  step2.bowOfLetheMode === "ignore_armour" ? "active" : ""
                }" data-step2-bow="ignore_armour" title="Fell Arrows: IGNORE ARMOUR">🏹 Ignore Armour</button>
              </div>`
          : "",
        p.surgicalStrikeAvailable
          ? `<button type="button" id="cbt-step2-surgical" class="mini-chip ${
              step2.useSurgicalStrike ? "active" : ""
            }" title="Once per Activation: grant IGNORE ARMOUR to this Melee Injury Roll">🗡 Surgical Strike (Ignore Armour)</button>`
          : "",
        p.vileFermentAvailable
          ? `<button type="button" id="cbt-step2-vile" class="mini-chip ${
              step2.useVileFerment ? "active" : ""
            }" title="Spend 2 Infection Markers from [${escapeHtml(
              attacker.code
            )}] to add +1 INJURY MODIFIER to all models hit by Vomitus">☣ Vile Ferment (−2☣ → +1 Inj Mod)</button>`
          : "",
      ]
        .filter(Boolean)
        .join("")
    : "";

  const botReadOnlyHeaderHtml =
    !isHumanAttacker && p.botAutoPlan.summaryBadges.length > 0
      ? `<div class="cbt-bot-readonly-chips" data-bot-readonly-spends><span class="cbt-bar-lbl">🤖 Bot:</span>${p.botAutoPlan.summaryBadges
          .map(
            (b) =>
              `<span class="cbt-bot-readonly-chip">${escapeHtml(b)}</span>`
          )
          .join("")}</div>`
      : "";

  const targetRowsHtml = p.hitSlots
    .map((hs, idx) => {
      const tp = store.findUnitProfile(hs.unitId);
      const ts = state.units[hs.unitId];
      if (!tp || !ts || isUnitNonBlocking(ts, ruleset.statusFlags)) return "";

      const isEnemy = tp.side !== attacker.side;
      const tgtController = resolveSideController(state, tp.side);
      const curMod = step2.perTargetModifiers[tp.id] ?? {};
      const botMod = p.botAutoPlan.perTargetModifiers[tp.id];

      const def = buildTargetDefenseProfile({
        state,
        ruleset,
        attackerProfile: attacker,
        attackerFactionId,
        attackerKws,
        attackerTokens,
        attackerDucatWeregild: attackerMetrics.costDucats,
        action,
        targetProfile: tp,
        targetState: ts,
        isLongRange,
        isPrimaryDirectOrScatterBaseTarget: hs.getsDirectOrScatterBaseBonus,
        impactPoint,
        subAttackIndex0: Math.max(0, fin.subAttackIndex - 1),
        toggles: {
          ...fin.toggles,
          useBloodMagic: effUseBloodMagic,
          ...(effBowMode ? { bowOfLetheMode: effBowMode } : {}),
          useSurgicalStrike: effUseSurgical,
          useVileFerment: effUseVile,
        },
      });

      const useBb = isHumanAttacker
        ? Boolean(isEnemy && curMod.useBloodbath && def.bloodbathAvailable)
        : Boolean(isEnemy && botMod?.useBloodbath);
      const pool = getTargetInjuryMarkerPool(
        tp,
        ts,
        ruleset.catalog,
        def.bloodbathCost,
        useBb
      );
      const atkOver =
        isEnemy &&
        sideHasOverindulgence(state, ruleset.catalog, attacker.side, attacker);

      const rawBloodReq = isHumanAttacker
        ? curMod.spendTargetBlood ?? 0
        : botMod?.spendTargetBlood ?? 0;
      const spendBlood =
        isEnemy && pool.maxExtraBloodDice > 0
          ? atkOver && (useBb || rawBloodReq >= 1)
            ? pool.maxExtraBloodDice
            : Math.max(0, Math.min(pool.maxExtraBloodDice, Math.round(rawBloodReq)))
          : 0;
      const rawInfReq = isHumanAttacker
        ? curMod.spendTargetInfection ?? 0
        : botMod?.spendTargetInfection ?? 0;
      const spendInfect =
        isEnemy && pool.maxExtraInfectionDice > 0
          ? Math.max(0, Math.min(pool.maxExtraInfectionDice, Math.round(rawInfReq)))
          : 0;
      const maxBless = ts.markers.blessing ?? 0;
      const spendBless =
        tgtController === "human"
          ? Math.max(
              0,
              Math.min(maxBless, Math.round(curMod.spendTargetBlessings ?? 0))
            )
          : p.botDefenderBlessingsByUnit[tp.id] ?? 0;

      step2.perTargetModifiers[tp.id] = {
        ...(useBb ? { useBloodbath: true } : {}),
        ...(spendBlood > 0 ? { spendTargetBlood: spendBlood } : {}),
        spendTargetInfection: spendInfect,
        ...(spendBless > 0 ? { spendTargetBlessings: spendBless } : {}),
      };

      const isMuradSplashDown = Boolean(
        action.isMuradBombard && !hs.getsDirectOrScatterBaseBonus
      );
      const statusSuffix = `${ts.flags.includes("down") ? " ↓" : ""}${
        def.hasUnspentTough ? " 🛡" : ""
      }`;
      const badgeHtml = hs.isFriendlySplash
        ? `<span class="cbt-target-badge is-friendly">⚠ [${escapeHtml(
            tp.code
          )} • FRIENDLY${statusSuffix}]</span>`
        : `<span class="cbt-target-badge side-${tp.side}">[🎯 ${escapeHtml(
            tp.code
          )}${statusSuffix}]</span>`;

      if (isMuradSplashDown) {
        return `
            <div class="cbt-target-row${
              hs.isFriendlySplash ? " is-friendly" : ""
            }" data-s2-target-row="${escapeHtml(tp.id)}">
              ${badgeHtml}
              <div class="cbt-target-controls">
                <span class="cbt-bar-status-pill is-caution">⬇ Echoing Blast Splash — Taken Down (No Injury Roll)</span>
              </div>
              <span class="cbt-target-odds-pill" data-s2-odds="${escapeHtml(
                tp.id
              )}">Down 100%</span>
            </div>
          `;
      }

      const critBonus = hs.isPrimaryCritEligible ? def.critBonusInjuryDice : 0;
      const netFlat = hs.isPrimaryCritEligible
        ? def.netInjuryOnCrit.netFlatMod
        : def.netInjuryOnNormal.netFlatMod;
      const isEffectiveDeadly = Boolean(
        action.parsed.hasDeadly ||
          def.infernalStrikeDeadly ||
          def.muradDirectDeadly
      );
      const keepCount = getInjuryKeepCount({
        isBloodbath: useBb,
        isDeadly: isEffectiveDeadly,
        isTortureInstrument: Boolean(action.isTortureInstrument),
      });
      const liveOdds = computeInjuryOdds({
        rulesetDice: ruleset.dice,
        keepCount,
        injuryDiceMod:
          def.baseInjuryDiceMod +
          critBonus +
          spendBlood +
          spendInfect -
          spendBless,
        netFlatMod: netFlat,
        isBloodbath: useBb,
        isGolem: def.isGolem,
        hasUnspentTough: def.hasUnspentTough,
        standfastDownToMinor: def.hasStandfast,
        soporificSmogMinorToDown: def.inSoporificSmog,
      });

      const bbDiceLabel = isEffectiveDeadly
        ? "4D6"
        : action.isTortureInstrument
        ? "2D6"
        : "3D6";
      const previewBbBlood = pool.bloodbathAvailable
        ? pool.infectionExtraBlocked
          ? Math.min(
              pool.blood,
              Math.max(
                0,
                def.bloodbathCost - Math.min(pool.infection, def.bloodbathCost)
              )
            )
          : Math.min(pool.blood, def.bloodbathCost)
        : 0;
      const previewBbInf = pool.bloodbathAvailable
        ? Math.max(0, def.bloodbathCost - previewBbBlood)
        : 0;
      const bbCostPart =
        previewBbBlood > 0 && previewBbInf > 0
          ? `${previewBbBlood}🩸+${previewBbInf}☣ → ${bbDiceLabel}`
          : previewBbInf > 0 && previewBbBlood === 0
          ? `${previewBbInf}☣ → ${bbDiceLabel}`
          : `${def.bloodbathCost}🩸 → ${bbDiceLabel}`;
      const bbLabel = def.concentratedAttackActive
        ? `Bloodbath (${bbCostPart} • 🎯 Concentrated)`
        : `Bloodbath (${bbCostPart})`;
      const bbTitle = def.concentratedAttackActive
        ? `Concentrated Attack (New Antioch Fireteam): partner already hit this standing target this joint Activation — Bloodbath costs ${def.bloodbathCost} Blood/Infection (min 2) → ${bbDiceLabel}`
        : ts.flags.includes("down")
        ? `Bloodbath vs Down target: spend ${def.bloodbathCost} Blood/Infection → ${bbDiceLabel}`
        : `Bloodbath: spend ${def.bloodbathCost} Blood/Infection → ${bbDiceLabel}`;

      const step2InjuryChips = buildStep2InjuryModifierChips({
        action,
        defense: def,
        isCrit: hs.isPrimaryCritEligible,
        isDirectOrScatterBase: hs.getsDirectOrScatterBaseBonus,
        isBurningInferno3Sin: Boolean(
          action.isBurningInferno && (action.sinCostFixed ?? 0) >= 3
        ),
      });
      const step2InjuryChipsHtml =
        step2InjuryChips.length > 0
          ? `<span class="cbt-s2-injury-chips" data-s2-injury-chips="${escapeHtml(
              tp.id
            )}">${renderModifierChipsHtml(step2InjuryChips)}</span>`
          : "";

      const showAtkMarkerCtrls =
        isHumanAttacker && isEnemy && (pool.blood > 0 || pool.infection > 0);
      const showDefBlessCtrl = tgtController === "human" && maxBless > 0;

      const atkControlsHtml = showAtkMarkerCtrls
        ? `
              ${
                pool.blood > 0
                  ? `<div class="cbt-bar-stepper-cell" title="${escapeHtml(
                      pool.bloodExtraBlocked
                        ? "Blood +1 InjD blocked (Cockroach Vitality / Mendelist Chemicals; Bloodbath still allowed)"
                        : `Spend [${tp.code}] Blood (+1 InjD each, max ${pool.maxExtraBloodDice})`
                    )}">
                      <span class="cbt-bar-lbl">🩸 Blood <em>/${pool.maxExtraBloodDice}</em></span>
                      ${renderDarkStepperHtml({
                        id: `cbt-s2-blood-${idx}`,
                        min: 0,
                        max: pool.maxExtraBloodDice,
                        value: spendBlood,
                        disabled: pool.maxExtraBloodDice <= 0,
                        dataAttrs: { "s2-uid": tp.id, "s2-field": "spendTargetBlood" },
                      })}
                    </div>`
                  : ""
              }
              ${
                pool.infection > 0 && !pool.infectionExtraBlocked
                  ? `<div class="cbt-bar-stepper-cell is-infection-stepper" title="Spend [${escapeHtml(
                      tp.code
                    )}] Infection (+1 InjD each, max ${pool.maxExtraInfectionDice})">
                      <span class="cbt-bar-lbl">☣ Infect <em>/${pool.maxExtraInfectionDice}</em></span>
                      ${renderDarkStepperHtml({
                        id: `cbt-s2-infect-${idx}`,
                        min: 0,
                        max: pool.maxExtraInfectionDice,
                        value: spendInfect,
                        dataAttrs: { "s2-uid": tp.id, "s2-field": "spendTargetInfection" },
                      })}
                    </div>`
                  : ""
              }
              ${
                pool.bloodbathAvailable
                  ? `<button type="button" class="mini-chip bloodbath-chip ${
                      useBb ? "active" : ""
                    }${
                      def.concentratedAttackActive ? " is-concentrated" : ""
                    }" data-s2-bb="${escapeHtml(
                      tp.id
                    )}" data-concentrated-attack="${
                      def.concentratedAttackActive ? "true" : "false"
                    }" title="${escapeHtml(bbTitle)}">🩸 ${escapeHtml(
                      bbLabel
                    )}</button>`
                  : ""
              }
            `
        : !isHumanAttacker && isEnemy && botMod
        ? `<span class="cbt-bot-readonly-chip">🤖 ${
            botMod.useBloodbath ? "Bloodbath " : ""
          }${
            (botMod.spendTargetBlood ?? 0) > 0
              ? `+${botMod.spendTargetBlood}🩸 `
              : ""
          }${
            (botMod.spendTargetInfection ?? 0) > 0
              ? `+${botMod.spendTargetInfection}☣`
              : ""
          }</span>`
        : "";

      const defBlessHtml = showDefBlessCtrl
        ? `<div class="cbt-bar-stepper-cell" title="[${escapeHtml(
            tp.code
          )}] spends Blessing (−1 InjD each, max ${maxBless})">
              <span class="cbt-bar-lbl">✦ Bless <em>/${maxBless}</em></span>
              ${renderDarkStepperHtml({
                id: `cbt-s2-bless-${idx}`,
                min: 0,
                max: maxBless,
                value: spendBless,
                dataAttrs: { "s2-uid": tp.id, "s2-field": "spendTargetBlessings" },
              })}
            </div>`
        : "";

      return `
          <div class="cbt-target-row${
            hs.isFriendlySplash ? " is-friendly" : ""
          }" data-s2-target-row="${escapeHtml(tp.id)}">
            ${badgeHtml}
            ${step2InjuryChipsHtml}
            <div class="cbt-target-controls">
              ${atkControlsHtml}
              ${defBlessHtml}
            </div>
            <span class="cbt-target-odds-pill" data-s2-odds="${escapeHtml(
              tp.id
            )}">Minor ${formatOddsPercent(
        liveOdds.minorHitProb
      )} • Down ${formatOddsPercent(
        liveOdds.downProb
      )} • Kill ${formatOddsPercent(liveOdds.outOfActionProb)}</span>
          </div>
        `;
    })
    .filter(Boolean)
    .join("");

  panelEl.classList.remove("hidden");
  panelEl.classList.add("is-bottom-bar");
  panelEl.innerHTML = `
      <div class="cbt-pre-injury-drawer" data-pending-combat-step="combat_pre_injury">
        <div class="cbt-bar-row cbt-bar-row-1">
          <span class="cbt-step-badge ${badgeClass}">${escapeHtml(
            p.step1SummaryText
          )}</span>
          <span class="cbt-bar-status-pill is-info">⚔ ${escapeHtml(
            attacker.code
          )} • ${escapeHtml(action.shortLabel)}</span>
          ${botReadOnlyHeaderHtml}
          <button type="button" id="cbt-s2-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
            step2.showManualInjury ? "primary-mini" : ""
          }" title="Enter physical Injury D6 rolls manually">🎲 Physical D6s</button>
          <div class="cbt-bar-row1-right">
            <button type="button" id="cbt-step2-roll-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta" ${
              !bmSinReady ? "disabled" : ""
            }>🎲 Roll Injury</button>
          </div>
        </div>
        ${
          abilitiesRowButtons
            ? `<div class="cbt-preinj-abilities-row">${abilitiesRowButtons}</div>`
            : ""
        }
        ${
          bmSinChipsHtml
            ? `<div class="cbt-bar-substrip cbt-bar-sin-strip">${bmSinChipsHtml}</div>`
            : ""
        }
        ${
          targetRowsHtml
            ? `<div class="cbt-bar-substrip cbt-bar-targets-strip">${renderMultiTargetScrollSectionHtml(
                targetRowsHtml,
                p.hitSlots.length
              )}</div>`
            : ""
        }
        ${
          step2.showManualInjury
            ? `<div class="cbt-bar-substrip cbt-bar-phys-strip">
                <span class="cbt-bar-lbl">🎲 Physical Injury D6s</span>
                <input type="text" id="cbt-s2-man-inj-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Injury D6s (e.g. 6,4)" value="${escapeHtml(
                  step2.manualInjuryCsv
                )}" />
              </div>`
            : ""
        }
      </div>
    `;

  // Bind Step 2 events
  panelEl
    .querySelector<HTMLButtonElement>("#cbt-step2-roll-btn")
    ?.addEventListener("click", () => handleResolvePreInjury());
  panelEl
    .querySelector<HTMLButtonElement>("#cbt-s2-toggle-manual")
    ?.addEventListener("click", () => {
      step2.showManualInjury = !step2.showManualInjury;
      rerender();
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-s2-man-inj-csv")
    ?.addEventListener("input", (e) => {
      step2.manualInjuryCsv = (e.target as HTMLInputElement).value;
    });
  panelEl
    .querySelector<HTMLButtonElement>("#cbt-step2-bm")
    ?.addEventListener("click", () => {
      step2.useBloodMagic = !step2.useBloodMagic;
      if (!step2.useBloodMagic) {
        step2.bloodMagicSeeded = false;
        step2.bloodMagicSinAlloc = {};
      }
      rerender();
      callbacks.onTogglesChanged?.();
    });
  if (isHumanAttacker && step2.useBloodMagic && p.bloodMagicAvailable) {
    bindSinDonorChipEvents(panelEl, {
      groupKey: "cbt-step2-bm-sin",
      donors: bmDonors,
      cost: 1,
      currentAllocation: step2.bloodMagicSinAlloc,
      donorOrder: step2.bloodMagicSinQueue.donorOrder,
      autoFilledCount: step2.bloodMagicSinQueue.autoFilledCount,
      onChange: (next, _c, nextQueue) => {
        step2.bloodMagicSinAlloc = next;
        if (nextQueue) step2.bloodMagicSinQueue = nextQueue;
        rerender();
        callbacks.onTogglesChanged?.();
      },
    });
  }
  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-step2-bow]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.step2Bow;
        if (mode === "injury_dice" || mode === "ignore_armour") {
          step2.bowOfLetheMode = mode;
          rerender();
          callbacks.onTogglesChanged?.();
        }
      });
    });
  panelEl
    .querySelector<HTMLButtonElement>("#cbt-step2-surgical")
    ?.addEventListener("click", () => {
      step2.useSurgicalStrike = !step2.useSurgicalStrike;
      rerender();
      callbacks.onTogglesChanged?.();
    });
  panelEl
    .querySelector<HTMLButtonElement>("#cbt-step2-vile")
    ?.addEventListener("click", () => {
      step2.useVileFerment = !step2.useVileFerment;
      rerender();
      callbacks.onTogglesChanged?.();
    });
  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-s2-bb]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = btn.dataset.s2Bb;
        if (!uid) return;
        const prev = step2.perTargetModifiers[uid] ?? {};
        step2.perTargetModifiers[uid] = {
          ...prev,
          useBloodbath: !prev.useBloodbath,
        };
        deck.activeDeckUnitId = uid;
        rerender();
        callbacks.onTogglesChanged?.();
      });
    });
  panelEl
    .querySelectorAll<HTMLInputElement>("[data-s2-uid][data-s2-field]")
    .forEach((inp) => {
      const apply = () => {
        const uid = inp.dataset.s2Uid;
        const field = inp.dataset.s2Field as
          | "spendTargetBlood"
          | "spendTargetInfection"
          | "spendTargetBlessings"
          | undefined;
        if (!uid || !field) return;
        const val = Math.max(0, Math.round(Number(inp.value) || 0));
        const prev = step2.perTargetModifiers[uid] ?? {};
        step2.perTargetModifiers[uid] = { ...prev, [field]: val };
        deck.activeDeckUnitId = uid;
        rerender();
        callbacks.onTogglesChanged?.();
      };
      inp.addEventListener("change", apply);
    });
  panelEl
    .querySelectorAll<HTMLElement>("[data-s2-target-row]")
    .forEach((row) => {
      const uid = row.dataset.s2TargetRow;
      if (!uid) return;
      row.addEventListener("pointerenter", () => {
        if (deck.activeDeckUnitId !== uid) {
          deck.activeDeckUnitId = uid;
          callbacks.onTogglesChanged?.();
        }
      });
    });
  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-stepper-target]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.stepperTarget;
        const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
        if (!tid) return;
        const inp = panelEl.querySelector<HTMLInputElement>(`#${tid}`);
        if (!inp || inp.disabled) return;
        const min = readInputBoundAttr(inp, "min");
        const max = readInputBoundAttr(inp, "max");
        const cur = Number.parseFloat(inp.value) || 0;
        const nextVal = stepDarkStepperValue(
          cur,
          dir,
          Number.isFinite(min) ? min : 0,
          Number.isFinite(max) ? max : 6,
          1
        );
        if (nextVal !== cur) {
          inp.value = String(nextVal);
          inp.dispatchEvent(new Event("change"));
        }
      });
    });
  bindMultiTargetScrollCue(panelEl);
}

/**
 * Builds a live Step 2 (`combat_pre_injury`) hover snapshot mirroring the exact conditional
 * post-hit `Minor / Down / Kill %` and `🩸 INJURY` chips rendered in the CombatPanel Step 2 drawer.
 */
export function buildPendingPreInjuryHoverSnapshot(
  store: EngineStore,
  step2: Step2PreInjuryState,
  activeDeckUnitId: string | null
): XcomStep2HoverSnapshot | null {
  const state = store.getState();
  const ruleset = store.getRuleset();
  const pending = getPendingCombatPreInjury(state);
  if (!pending) return null;

  const p = pending.payload;
  const fin = p.finalization;
  const attacker = store.findUnitProfile(fin.attackerId);
  const attackerState = state.units[fin.attackerId];
  const action = extractUnitCombatActions(state, ruleset, fin.attackerId, {
    freeStrikeOnly: fin.actionMode === "free_strike",
    ignoreActivationLocks: true,
    activeSequenceActionKey: fin.actionKey,
  }).find((a) => a.actionKey === fin.actionKey);
  if (!attacker || !attackerState || !action) return null;

  const isHumanAttacker = p.attackerController === "human";
  const attackerFactionId = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    attacker
  );
  const attackerMetrics = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId: attackerFactionId,
    profile: attacker,
  });
  const attackerKws = new Set(attackerMetrics.keywords);
  const attackerTokens = collectUnitTraitTokens(
    attacker,
    ruleset.catalog,
    attackerFactionId ?? undefined
  );
  const isLongRange =
    action.isRangedAttack &&
    !action.isPistolInMelee &&
    typeof action.rangeInches === "number" &&
    fin.rangeInches > action.rangeInches * 0.5 + 1e-4;
  const impactPoint =
    p.blastOutcome?.blastCenter ??
    fin.targetPoint ??
    (fin.effectiveTargetUnitId && state.units[fin.effectiveTargetUnitId]
      ? {
          x: state.units[fin.effectiveTargetUnitId]!.x,
          y: state.units[fin.effectiveTargetUnitId]!.y,
        }
      : null);

  const effUseBloodMagic = isHumanAttacker
    ? step2.useBloodMagic && p.bloodMagicAvailable
    : p.botAutoPlan.useBloodMagic;
  const effBowMode = isHumanAttacker
    ? p.bowOfLetheAvailable
      ? step2.bowOfLetheMode
      : undefined
    : p.botAutoPlan.bowOfLetheMode;
  const effUseSurgical = isHumanAttacker
    ? step2.useSurgicalStrike && p.surgicalStrikeAvailable
    : p.botAutoPlan.useSurgicalStrike;
  const effUseVile = isHumanAttacker
    ? step2.useVileFerment && p.vileFermentAvailable
    : p.botAutoPlan.useVileFerment;

  const targets: XcomStep2TargetCardEntry[] = [];
  for (const hs of p.hitSlots) {
    const tp = store.findUnitProfile(hs.unitId);
    const ts = state.units[hs.unitId];
    if (!tp || !ts || isUnitNonBlocking(ts, ruleset.statusFlags)) continue;

    const isEnemy = tp.side !== attacker.side;
    const tgtController = resolveSideController(state, tp.side);
    const curMod = step2.perTargetModifiers[tp.id] ?? {};
    const botMod = p.botAutoPlan.perTargetModifiers[tp.id];

    const def = buildTargetDefenseProfile({
      state,
      ruleset,
      attackerProfile: attacker,
      attackerFactionId,
      attackerKws,
      attackerTokens,
      attackerDucatWeregild: attackerMetrics.costDucats,
      action,
      targetProfile: tp,
      targetState: ts,
      isLongRange,
      isPrimaryDirectOrScatterBaseTarget: hs.getsDirectOrScatterBaseBonus,
      impactPoint,
      subAttackIndex0: Math.max(0, fin.subAttackIndex - 1),
      toggles: {
        ...fin.toggles,
        useBloodMagic: effUseBloodMagic,
        ...(effBowMode ? { bowOfLetheMode: effBowMode } : {}),
        useSurgicalStrike: effUseSurgical,
        useVileFerment: effUseVile,
      },
    });

    const useBb = isHumanAttacker
      ? Boolean(isEnemy && curMod.useBloodbath && def.bloodbathAvailable)
      : Boolean(isEnemy && botMod?.useBloodbath);
    const pool = getTargetInjuryMarkerPool(
      tp,
      ts,
      ruleset.catalog,
      def.bloodbathCost,
      useBb
    );
    const atkOver =
      isEnemy &&
      sideHasOverindulgence(state, ruleset.catalog, attacker.side, attacker);
    const rawBloodReq = isHumanAttacker
      ? curMod.spendTargetBlood ?? 0
      : botMod?.spendTargetBlood ?? 0;
    const spendBlood =
      isEnemy && pool.maxExtraBloodDice > 0
        ? atkOver && (useBb || rawBloodReq >= 1)
          ? pool.maxExtraBloodDice
          : Math.max(0, Math.min(pool.maxExtraBloodDice, Math.round(rawBloodReq)))
        : 0;
    const rawInfReq = isHumanAttacker
      ? curMod.spendTargetInfection ?? 0
      : botMod?.spendTargetInfection ?? 0;
    const spendInfect =
      isEnemy && pool.maxExtraInfectionDice > 0
        ? Math.max(0, Math.min(pool.maxExtraInfectionDice, Math.round(rawInfReq)))
        : 0;
    const maxBless = ts.markers.blessing ?? 0;
    const spendBless =
      tgtController === "human"
        ? Math.max(
            0,
            Math.min(maxBless, Math.round(curMod.spendTargetBlessings ?? 0))
          )
        : p.botDefenderBlessingsByUnit[tp.id] ?? 0;

    const isMuradSplashDown = Boolean(
      action.isMuradBombard && !hs.getsDirectOrScatterBaseBonus
    );
    const critBonus = hs.isPrimaryCritEligible ? def.critBonusInjuryDice : 0;
    const netFlat = hs.isPrimaryCritEligible
      ? def.netInjuryOnCrit.netFlatMod
      : def.netInjuryOnNormal.netFlatMod;
    const isEffectiveDeadly = Boolean(
      action.parsed.hasDeadly ||
        def.infernalStrikeDeadly ||
        def.muradDirectDeadly
    );
    const keepCount = getInjuryKeepCount({
      isBloodbath: useBb,
      isDeadly: isEffectiveDeadly,
      isTortureInstrument: Boolean(action.isTortureInstrument),
    });
    const liveOdds = computeInjuryOdds({
      rulesetDice: ruleset.dice,
      keepCount,
      injuryDiceMod:
        def.baseInjuryDiceMod +
        critBonus +
        spendBlood +
        spendInfect -
        spendBless,
      netFlatMod: netFlat,
      isBloodbath: useBb,
      isGolem: def.isGolem,
      hasUnspentTough: def.hasUnspentTough,
      standfastDownToMinor: def.hasStandfast,
      soporificSmogMinorToDown: def.inSoporificSmog,
    });

    const injuryChips: ModifierChip[] = buildStep2InjuryModifierChips({
      action,
      defense: def,
      isCrit: hs.isPrimaryCritEligible,
      isDirectOrScatterBase: hs.getsDirectOrScatterBaseBonus,
      isBurningInferno3Sin: Boolean(
        action.isBurningInferno && (action.sinCostFixed ?? 0) >= 3
      ),
    });
    if (useBb) {
      injuryChips.unshift({
        label: `Bloodbath (${keepCount}D6)`,
        tone: "pos",
        tooltip: `Active Bloodbath: rolling ${keepCount}D6 and adding all dice together.`,
      });
    }
    if (spendBlood > 0) {
      injuryChips.push({
        label: `Blood +${spendBlood} InjD`,
        tone: "pos",
        tooltip: `Spending ${spendBlood} Blood Marker(s) for +${spendBlood} INJURY DICE.`,
      });
    }
    if (spendInfect > 0) {
      injuryChips.push({
        label: `Infect +${spendInfect} InjD`,
        tone: "pos",
        tooltip: `Spending ${spendInfect} Infection Marker(s) for +${spendInfect} INJURY DICE.`,
      });
    }
    if (spendBless > 0) {
      injuryChips.push({
        label: `Blessing −${spendBless} InjD`,
        tone: "neg",
        tooltip: `Defender spending ${spendBless} Blessing Marker(s) for −${spendBless} INJURY DICE.`,
      });
    }
    if (effUseBloodMagic) {
      injuryChips.push({
        label: "Blood Magic +1 InjD",
        tone: "pos",
        tooltip: "Blood Magic (1 Sin): +1 INJURY DICE.",
      });
    }
    if (effUseSurgical) {
      injuryChips.push({
        label: "Surgical Strike",
        tone: "pos",
        tooltip: "Surgical Strike: grants IGNORE ARMOUR to this Melee Injury Roll.",
      });
    }
    if (effUseVile) {
      injuryChips.push({
        label: "Vile Ferment +1 Mod",
        tone: "pos",
        tooltip: "Vile Ferment (−2 Infection): +1 INJURY MODIFIER.",
      });
    }

    const toughStatus =
      def.toughStatus ??
      (def.hasUnspentTough
        ? "ready"
        : def.hasToughKeyword
        ? "spent"
        : "none");

    targets.push({
      unitId: tp.id,
      code: tp.code,
      name: tp.name,
      side: tp.side,
      isFriendlyToAttacker: hs.isFriendlySplash,
      isDown: ts.flags.includes("down"),
      hasUnspentTough: def.hasUnspentTough,
      toughStatus,
      toughBlockerReason: def.toughBlockerReason ?? null,
      isGolem: def.isGolem,
      isMuradSplashDown,
      minorProb: liveOdds.minorHitProb,
      downProb: liveOdds.downProb,
      regularDownProb: liveOdds.regularDownProb,
      stripToughProb: liveOdds.stripToughProb,
      outOfActionProb: liveOdds.outOfActionProb,
      injuryChips,
    });
  }

  if (targets.length === 0) return null;
  const activeUnitId =
    activeDeckUnitId && targets.some((t) => t.unitId === activeDeckUnitId)
      ? activeDeckUnitId
      : targets[0].unitId;
  const rangeBadge = action.isMeleeAttack
    ? `MELEE ${fin.rangeInches.toFixed(2)}"`
    : action.isPistolInMelee
    ? `PISTOL ${fin.rangeInches.toFixed(2)}"`
    : `${fin.rangeInches.toFixed(1)}" ${isLongRange ? "LONG" : "SHORT"}`;

  return {
    weaponLabel: action.shortLabel,
    step1BadgeKind: p.step1BadgeKind,
    step1RollTotal:
      fin.actionOutcome === "AUTO_SUCCESS" || fin.actionOutcome === "NO_ROLL"
        ? null
        : fin.actionKeptSum,
    isAutoHit:
      p.step1BadgeKind === "auto_hit" ||
      fin.actionOutcome === "AUTO_SUCCESS" ||
      fin.actionOutcome === "NO_ROLL",
    rangeBadge,
    targets,
    activeUnitId,
  };
}

export function renderPendingLedgeFallDrawer(
  ctx: {
    panelEl: HTMLDivElement;
    store: EngineStore;
    ledge: LedgeFallState;
    handleResolveLedgeFall: () => void;
    rerender: () => void;
  },
  state: MatchState,
  pending: {
    reactionId: string;
    awaitingSide: "south" | "north";
    payload: PendingCombatLedgeFallPayload;
  }
): void {
  const { panelEl, store, ledge, handleResolveLedgeFall, rerender } = ctx;
  const ruleset = store.getRuleset();
  const p = pending.payload;
  const chk = p.checks[0];
  if (!chk) {
    panelEl.classList.add("hidden");
    return;
  }
  const victimProf = store.findUnitProfile(chk.unitId);
  const victimState = state.units[chk.unitId];
  if (!victimProf || !victimState) {
    panelEl.classList.add("hidden");
    return;
  }

  const rKey = `${pending.reactionId}:${chk.unitId}`;
  if (ledge.reactionKey !== rKey) {
    ledge.reactionKey = rKey;
    ledge.blessSpent = 0;
    ledge.bloodSpent = 0;
    ledge.infectSpent = 0;
    ledge.showManual = false;
    ledge.manualActionCsv = "";
    ledge.manualFallInjCsv = "";
  }

  const victimController = resolveSideController(state, victimProf.side);
  const oppSide = victimProf.side === "south" ? "north" : "south";
  const oppController = resolveSideController(state, oppSide);
  const maxBless = victimState.markers.blessing ?? 0;
  const oppPools = getOpponentSpendableSuccessRollPools({
    state,
    profile: victimProf,
    uState: victimState,
    catalog: ruleset.catalog,
    isMeleeAttack: false,
  });
  ledge.blessSpent = Math.max(0, Math.min(maxBless, ledge.blessSpent));
  ledge.bloodSpent = Math.max(0, Math.min(oppPools.bloodMax, ledge.bloodSpent));
  ledge.infectSpent = Math.max(
    0,
    Math.min(oppPools.infectionMax, ledge.infectSpent)
  );

  const previewMods = evaluateUnitStuntModifiers(
    state,
    ruleset,
    chk.unitId,
    "ledge_knockdown",
    {
      overrideIsDown: false,
      blessingSpent: ledge.blessSpent,
      bloodSpentByOpponent: ledge.bloodSpent,
      infectionSpentByOpponent: ledge.infectSpent,
    }
  );

  const diceSign =
    previewMods.diceMod > 0
      ? `+${previewMods.diceMod}D`
      : previewMods.diceMod < 0
      ? `${previewMods.diceMod}D`
      : "2D6";
  const showVictimBless = victimController === "human" && maxBless > 0;
  const showOppBlood = oppController === "human" && oppPools.bloodMax > 0;
  const showOppInfect = oppController === "human" && oppPools.infectionMax > 0;

  panelEl.classList.remove("hidden");
  panelEl.classList.add("is-bottom-bar");
  panelEl.innerHTML = `
      <div class="cbt-pre-injury-drawer" data-pending-combat-step="combat_ledge_fall">
        <div class="cbt-bar-row cbt-bar-row-1">
          <span class="cbt-step-badge is-scatter">⚠ LEDGE CHECK: [${escapeHtml(
            chk.code
          )}] within 1" of −${chk.ledge.dropInches.toFixed(1)}" drop — Roll 7+ to hold edge</span>
          <span class="cbt-bar-status-pill is-info">${escapeHtml(
            diceSign
          )} (Pre-Down • 0 Down penalty)${
    chk.ledge.dropInches >= ruleset.movement.fallMinDropInches &&
    !previewMods.immuneToFallInjury
      ? ` • Fail: Fall +${Math.floor(
          chk.ledge.dropInches /
            (ruleset.movement.fallBonusDicePerInches || 3.0)
        )} InjD`
      : ""
  }</span>
          <button type="button" id="cbt-ledge-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
            ledge.showManual ? "primary-mini" : ""
          }" title="Enter physical D6 rolls for Ledge Check & Fall Injury">🎲 Physical D6s</button>
          <div class="cbt-bar-row1-right">
            <button type="button" id="cbt-ledge-roll-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta">🎲 Roll Ledge Check (7+)</button>
          </div>
        </div>
        ${
          showVictimBless || showOppBlood || showOppInfect
            ? `<div class="cbt-bar-substrip cbt-bar-targets-strip">
                <div class="cbt-target-row">
                  <div class="cbt-target-controls">
                    ${
                      showVictimBless
                        ? `<div class="cbt-bar-stepper-cell" title="[${escapeHtml(
                            chk.code
                          )}] spends Blessing (+1D each, max ${maxBless})">
                            <span class="cbt-bar-lbl">✦ Bless (+1D) <em>/${maxBless}</em></span>
                            ${renderDarkStepperHtml({
                              id: "cbt-ledge-bless",
                              min: 0,
                              max: maxBless,
                              value: ledge.blessSpent,
                            })}
                          </div>`
                        : ""
                    }
                    ${
                      showOppBlood
                        ? `<div class="cbt-bar-stepper-cell" title="Opponent spends [${escapeHtml(
                            chk.code
                          )}] pre-Down Blood (−1D each, max ${oppPools.bloodMax})">
                            <span class="cbt-bar-lbl">Opponent: 🩸 Blood (−1D) <em>/${oppPools.bloodMax}</em></span>
                            ${renderDarkStepperHtml({
                              id: "cbt-ledge-blood",
                              min: 0,
                              max: oppPools.bloodMax,
                              value: ledge.bloodSpent,
                            })}
                          </div>`
                        : ""
                    }
                    ${
                      showOppInfect
                        ? `<div class="cbt-bar-stepper-cell is-infection-stepper" title="Opponent spends [${escapeHtml(
                            chk.code
                          )}] pre-Down Infection (−1D each, max ${oppPools.infectionMax})">
                            <span class="cbt-bar-lbl">☣ Infect (−1D) <em>/${oppPools.infectionMax}</em></span>
                            ${renderDarkStepperHtml({
                              id: "cbt-ledge-infect",
                              min: 0,
                              max: oppPools.infectionMax,
                              value: ledge.infectSpent,
                            })}
                          </div>`
                        : ""
                    }
                  </div>
                </div>
              </div>`
            : ""
        }
        ${
          ledge.showManual
            ? `<div class="cbt-bar-substrip cbt-bar-phys-strip">
                <span class="cbt-bar-lbl">🎲 Ledge Save D6s</span>
                <input type="text" id="cbt-ledge-man-act" class="field-input compact-input cbt-bar-csv-input" placeholder="e.g. 2,3" value="${escapeHtml(
                  ledge.manualActionCsv
                )}" />
                <span class="cbt-bar-lbl">Fall Injury D6s</span>
                <input type="text" id="cbt-ledge-man-inj" class="field-input compact-input cbt-bar-csv-input" placeholder="e.g. 6,5,2" value="${escapeHtml(
                  ledge.manualFallInjCsv
                )}" />
              </div>`
            : ""
        }
      </div>
    `;

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-ledge-roll-btn")
    ?.addEventListener("click", () => handleResolveLedgeFall());
  panelEl
    .querySelector<HTMLButtonElement>("#cbt-ledge-toggle-manual")
    ?.addEventListener("click", () => {
      ledge.showManual = !ledge.showManual;
      rerender();
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-ledge-man-act")
    ?.addEventListener("input", (e) => {
      ledge.manualActionCsv = (e.target as HTMLInputElement).value;
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-ledge-man-inj")
    ?.addEventListener("input", (e) => {
      ledge.manualFallInjCsv = (e.target as HTMLInputElement).value;
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-ledge-bless")
    ?.addEventListener("change", (e) => {
      ledge.blessSpent = Math.max(
        0,
        Math.min(maxBless, Math.round(Number((e.target as HTMLInputElement).value) || 0))
      );
      rerender();
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-ledge-blood")
    ?.addEventListener("change", (e) => {
      ledge.bloodSpent = Math.max(
        0,
        Math.min(
          oppPools.bloodMax,
          Math.round(Number((e.target as HTMLInputElement).value) || 0)
        )
      );
      rerender();
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-ledge-infect")
    ?.addEventListener("change", (e) => {
      ledge.infectSpent = Math.max(
        0,
        Math.min(
          oppPools.infectionMax,
          Math.round(Number((e.target as HTMLInputElement).value) || 0)
        )
      );
      rerender();
    });
  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-stepper-target]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.stepperTarget;
        const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
        if (!tid) return;
        const inp = panelEl.querySelector<HTMLInputElement>(`#${tid}`);
        if (!inp || inp.disabled) return;
        const min = readInputBoundAttr(inp, "min");
        const max = readInputBoundAttr(inp, "max");
        const cur = Number.parseFloat(inp.value) || 0;
        const nextVal = stepDarkStepperValue(
          cur,
          dir,
          Number.isFinite(min) ? min : 0,
          Number.isFinite(max) ? max : 6,
          1
        );
        if (nextVal !== cur) {
          inp.value = String(nextVal);
          inp.dispatchEvent(new Event("change"));
        }
      });
    });
}

export function renderUnifiedPostRollChoiceBar(
  panelEl: HTMLDivElement,
  choiceState: PostRollChoiceState,
  rerender: () => void,
  input: {
    reactionKey: string;
    containerDataAttr: string;
    badgeText: string;
    badgeClass: string;
    outcomeBadgeText?: string | null;
    outcomeBadgeClass?: string;
    rollBreakdown?: string | null;
    targetLabel?: string | null;
    options: Array<{
      id: string;
      label: string;
      dataAttrs: Record<string, string>;
    }>;
    defaultChoiceId: string;
    onApply: (selectedId: string) => void;
  }
): void {
  if (choiceState.postRollChoiceReactionKey !== input.reactionKey) {
    choiceState.postRollChoiceReactionKey = input.reactionKey;
    choiceState.postRollSelectedChoiceId = input.defaultChoiceId;
  }
  if (!input.options.some((o) => o.id === choiceState.postRollSelectedChoiceId)) {
    choiceState.postRollSelectedChoiceId =
      input.options[0]?.id ?? input.defaultChoiceId;
  }

  const pillsHtml = input.options
    .map((opt) => {
      const selected = opt.id === choiceState.postRollSelectedChoiceId;
      const attrs = Object.entries(opt.dataAttrs)
        .map(([k, v]) => `data-${k}="${escapeHtml(v)}"`)
        .join(" ");
      return `<button type="button" class="cbt-choice-pill${
        selected ? " is-selected" : ""
      }" role="radio" aria-checked="${
        selected ? "true" : "false"
      }" data-choice-key="${escapeHtml(opt.id)}" ${attrs}>${
        selected ? "✓ " : ""
      }${escapeHtml(opt.label)}</button>`;
    })
    .join("");

  panelEl.classList.remove("hidden");
  panelEl.classList.add("is-bottom-bar");
  panelEl.innerHTML = `
      <div class="cbt-choice-bar" ${input.containerDataAttr}>
        <div class="cbt-choice-context">
          <span class="${escapeHtml(input.badgeClass)}">${escapeHtml(
            input.badgeText
          )}</span>
          ${
            input.outcomeBadgeText
              ? `<span class="cbt-bar-status-pill ${escapeHtml(
                  input.outcomeBadgeClass ?? "is-good"
                )}">${escapeHtml(input.outcomeBadgeText)}</span>`
              : ""
          }
          ${
            input.rollBreakdown
              ? `<span class="cbt-bar-status-pill is-info cbt-roll-breakdown-pill" data-roll-breakdown>${escapeHtml(
                  input.rollBreakdown
                )}</span>`
              : ""
          }
          ${
            input.targetLabel
              ? `<span class="cbt-bar-status-pill">${escapeHtml(
                  input.targetLabel
                )}</span>`
              : ""
          }
        </div>
        <div class="cbt-choice-pills" role="radiogroup" aria-label="${escapeHtml(
          input.badgeText
        )}">
          ${pillsHtml}
        </div>
        <div class="cbt-choice-apply-zone">
          <button type="button" id="cbt-choice-apply-btn" class="action-btn dice-roll-btn compact-btn cbt-resolve-btn cbt-bar-cta" data-choice-apply>✓ Apply</button>
        </div>
      </div>
    `;

  panelEl
    .querySelectorAll<HTMLButtonElement>(".cbt-choice-pill[data-choice-key]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextKey = btn.dataset.choiceKey;
        if (!nextKey) return;
        choiceState.postRollSelectedChoiceId = nextKey;
        rerender();
      });
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-choice-apply-btn")
    ?.addEventListener("click", () => {
      input.onApply(choiceState.postRollSelectedChoiceId);
    });
}

export function renderPendingPostDamageBar(
  ctx: {
    panelEl: HTMLDivElement;
    store: EngineStore;
    choiceState: PostRollChoiceState;
    handleResolvePostDamage: (opts: {
      parasiteHostChoice?: "remove_blood" | "remove_infection" | "keep";
      visceraSelfSacrificeCount?: number;
      knightlyCodeChoice?: KnightlyCodePostDamageChoice;
      blessedMillstoneChoice?: "drop" | "keep";
    }) => void;
    rerender: () => void;
  },
  state: MatchState,
  pending: {
    reactionId: string;
    awaitingSide: "south" | "north";
    payload: PendingCombatPostDamagePayload;
  }
): void {
  const { panelEl, store, choiceState, handleResolvePostDamage, rerender } = ctx;
  const ruleset = store.getRuleset();
  const p = pending.payload;
  const fin = p.finalization;
  const attacker = store.findUnitProfile(fin.attackerId);

  type Step3Opt = {
    id: string;
    label: string;
    dataAttrs: Record<string, string>;
  };
  const options: Step3Opt[] = [];
  let title = "Post-Damage Choice";
  let hookKind = "generic";
  let defaultChoiceId = "";

  if (p.blessedMillstoneEligible) {
    title = "Blessed Millstone (Weighted with Sin)";
    hookKind = "millstone";
    const baseMove = attacker
      ? resolveEffectiveUnitMoveCharacteristic(
          attacker,
          ruleset.catalog,
          state
        ).effectiveMoveCharacteristicInches
      : 6;
    options.push(
      {
        id: "drop",
        label: `🪨 Drop Millstone (Move ${baseMove - 1}" → ${
          baseMove + 1
        }" • Lose extra +1 InjD vs Down)`,
        dataAttrs: { "s3-millstone": "drop" },
      },
      {
        id: "keep",
        label: `⛓ Keep Millstone (Stay ${
          baseMove - 1
        }" Move • Keep extra +1 InjD vs Down)`,
        dataAttrs: { "s3-millstone": "keep" },
      }
    );
    defaultChoiceId = "drop";
  } else if (p.knightlyCodeEligible) {
    title = "Knightly Code";
    hookKind = "knightly";
    if (p.knightlyCodeCanGainSelfBlessing) {
      options.push({
        id: "blessing",
        label: "+1 ✦ Blessing (Self)",
        dataAttrs: { "s3-knightly": "blessing" },
      });
    }
    for (const ally of p.knightlyCodeWoundedAllies ?? []) {
      options.push({
        id: `ally:${ally.unitId}`,
        label: `−1 🩸 [${ally.code}]`,
        dataAttrs: { "s3-knightly-ally": ally.unitId },
      });
    }
    options.push({
      id: "skip",
      label: "Skip",
      dataAttrs: { "s3-knightly": "skip" },
    });
    defaultChoiceId = options[0]?.id ?? "skip";
  } else if (p.parasiteHostEligible) {
    title = "Parasite Host";
    hookKind = "parasite";
    if (p.parasiteCanRemoveBlood) {
      options.push({
        id: "remove_blood",
        label: "−1 🩸 Blood",
        dataAttrs: { "s3-parasite": "remove_blood" },
      });
    }
    if (p.parasiteCanRemoveInfection) {
      options.push({
        id: "remove_infection",
        label: "−1 ☣ Infect",
        dataAttrs: { "s3-parasite": "remove_infection" },
      });
    }
    options.push({
      id: "keep",
      label: "Keep Markers",
      dataAttrs: { "s3-parasite": "keep" },
    });
    defaultChoiceId = options[0]?.id ?? "keep";
  } else if (p.visceraSelfSacrificeEligible) {
    title = "Self Sacrifice (Viscera Cannon)";
    hookKind = "viscera";
    options.push({
      id: "0",
      label: "0 (Skip)",
      dataAttrs: { "s3-viscera": "0" },
    });
    for (let n = 1; n <= p.visceraMaxPump; n++) {
      options.push({
        id: String(n),
        label: `+${n}🩸 → +${n}☣`,
        dataAttrs: { "s3-viscera": String(n) },
      });
    }
    defaultChoiceId = p.visceraMaxPump >= 1 ? "1" : "0";
  }

  const primaryOutcomeBadge = /out of action|ooa/i.test(p.injurySummaryText)
    ? "💀 Out of Action"
    : "✓ Hit Resolved";

  renderUnifiedPostRollChoiceBar(panelEl, choiceState, rerender, {
    reactionKey: `${pending.reactionId}:${hookKind}`,
    containerDataAttr: 'data-pending-combat-step="combat_post_damage"',
    badgeText: `✦ ${attacker?.code ?? fin.attackerId} • ${title}`,
    badgeClass: "cbt-step-badge is-hit",
    outcomeBadgeText: primaryOutcomeBadge,
    outcomeBadgeClass: "is-good",
    rollBreakdown: p.injurySummaryText,
    targetLabel: null,
    options,
    defaultChoiceId,
    onApply: (selectedId) => {
      if (hookKind === "millstone") {
        const c = selectedId === "keep" ? "keep" : "drop";
        handleResolvePostDamage({ blessedMillstoneChoice: c });
      } else if (hookKind === "knightly") {
        if (selectedId === "blessing") {
          handleResolvePostDamage({
            knightlyCodeChoice: { kind: "blessing" },
          });
        } else if (selectedId.startsWith("ally:")) {
          handleResolvePostDamage({
            knightlyCodeChoice: {
              kind: "heal_blood",
              targetUnitId: selectedId.slice(5),
            },
          });
        } else {
          handleResolvePostDamage({
            knightlyCodeChoice: { kind: "skip" },
          });
        }
      } else if (hookKind === "parasite") {
        const c =
          (selectedId as "remove_blood" | "remove_infection" | "keep") ??
          "keep";
        handleResolvePostDamage({ parasiteHostChoice: c });
      } else if (hookKind === "viscera") {
        const n = Number(selectedId);
        handleResolvePostDamage({
          visceraSelfSacrificeCount: Number.isFinite(n) ? n : 0,
        });
      }
    },
  });
}

export function renderPendingSpecialChoiceBar(
  ctx: {
    panelEl: HTMLDivElement;
    store: EngineStore;
    callbacks: CombatPanelCallbacks;
    choiceState: PostRollChoiceState;
    sp: SpecialActionsBarState;
    rerender: () => void;
  },
  _state: MatchState,
  pending: PendingSpecialActionChoice
): void {
  const { panelEl, store, callbacks, choiceState, sp, rerender } = ctx;
  const ruleset = store.getRuleset();
  const actor = store.findUnitProfile(pending.actorUnitId);
  const target = store.findUnitProfile(pending.targetUnitId);
  const actionName = getSpecialActionDisplayName(pending.actionId);

  // Compact single-row post-roll D3 Split + Stand-Up Allocator (`Arise and be Healed!` / `'Ilm al-Mīzān`)
  if (pending.d3Allocator) {
    const alloc = pending.d3Allocator;
    if (choiceState.d3AllocReactionId !== pending.reactionId) {
      choiceState.d3AllocReactionId = pending.reactionId;
      choiceState.d3AllocStandUp = alloc.defaultStandUp;
      choiceState.d3AllocBlood = alloc.defaultRemoveBlood;
      choiceState.d3AllocInfect = alloc.defaultRemoveInfection;
    }
    const maxBloodNow = Math.min(
      alloc.removableBlood,
      Math.max(0, alloc.d3Roll - choiceState.d3AllocInfect)
    );
    const maxInfectNow = Math.min(
      alloc.removableInfection,
      Math.max(0, alloc.d3Roll - choiceState.d3AllocBlood)
    );
    const usedBudget = choiceState.d3AllocBlood + choiceState.d3AllocInfect;

    const standBtnHtml = alloc.targetIsDown
      ? `<button
            type="button"
            id="cbt-d3-stand-btn"
            class="cbt-d3-stand-toggle ${
              choiceState.d3AllocStandUp && alloc.canStandUp ? "active" : ""
            }"
            ${!alloc.canStandUp ? "disabled" : ""}
            title="${escapeHtml(
              alloc.canStandUp
                ? "Stand target up at no cost to movement"
                : alloc.standUpBlockedReason ?? "Target cannot stand up"
            )}"
          >${choiceState.d3AllocStandUp && alloc.canStandUp ? "✓ Stand Up" : "☐ Stand Up"}</button>`
      : "";

    const bloodCtrlHtml =
      alloc.removableBlood > 0
        ? `
            <div class="cbt-bar-stepper-cell" title="Remove Blood Markers (budget ${usedBudget}/${alloc.d3Roll})">
              <span class="cbt-bar-lbl">🩸 Blood</span>
              <button type="button" class="step-btn" data-d3-step="blood:-1" ${
                choiceState.d3AllocBlood <= 0 ? "disabled" : ""
              }>−</button>
              <strong data-d3-val="blood">${choiceState.d3AllocBlood}</strong>
              <button type="button" class="step-btn" data-d3-step="blood:1" ${
                choiceState.d3AllocBlood >= maxBloodNow ? "disabled" : ""
              }>+</button>
            </div>
          `
        : alloc.bloodBlockedReason
        ? `<span class="cbt-bar-status-pill is-warn" title="${escapeHtml(
            alloc.bloodBlockedReason
          )}">🩸 Blocked</span>`
        : "";

    const infectCtrlHtml =
      alloc.removableInfection > 0
        ? `
            <div class="cbt-bar-stepper-cell is-infection-stepper" title="Remove Infection Markers (budget ${usedBudget}/${alloc.d3Roll})">
              <span class="cbt-bar-lbl">☣ Infect</span>
              <button type="button" class="step-btn" data-d3-step="infect:-1" ${
                choiceState.d3AllocInfect <= 0 ? "disabled" : ""
              }>−</button>
              <strong data-d3-val="infect">${choiceState.d3AllocInfect}</strong>
              <button type="button" class="step-btn" data-d3-step="infect:1" ${
                choiceState.d3AllocInfect >= maxInfectNow ? "disabled" : ""
              }>+</button>
            </div>
          `
        : "";

    panelEl.classList.remove("hidden");
    panelEl.classList.add("is-bottom-bar");
    panelEl.innerHTML = `
        <div class="cbt-bar-row cbt-bar-main-row cbt-special-choice-row cbt-d3-alloc-bar" data-pending-special-choice="${escapeHtml(
          pending.actionId
        )}" data-d3-allocator="true">
          <span class="cbt-mode-badge mode-special">✨ ${escapeHtml(
            actionName
          )} — D3 = ${alloc.d3Roll}</span>
          ${
            alloc.rollBreakdown
              ? `<span class="cbt-bar-status-pill is-good cbt-roll-breakdown-pill" data-roll-breakdown>${escapeHtml(
                  alloc.rollBreakdown
                )}</span>`
              : ""
          }
          ${
            target
              ? `<span class="cbt-bar-status-pill">→ [${escapeHtml(
                  target.code
                )}] ${escapeHtml(target.name)}</span>`
              : ""
          }
          ${standBtnHtml}
          ${bloodCtrlHtml}
          ${infectCtrlHtml}
          <div class="cbt-bar-actions-right">
            <button type="button" id="cbt-d3-apply-btn" class="cbt-roll-btn" data-sp-choice="d3_allocate">✓ Apply Heal</button>
          </div>
        </div>
      `;

    panelEl
      .querySelector<HTMLButtonElement>("#cbt-d3-stand-btn")
      ?.addEventListener("click", () => {
        if (!alloc.canStandUp) return;
        choiceState.d3AllocStandUp = !choiceState.d3AllocStandUp;
        rerender();
      });

    panelEl
      .querySelectorAll<HTMLButtonElement>("[data-d3-step]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [kind, dStr] = (btn.dataset.d3Step ?? "").split(":");
          const delta = Number(dStr);
          if (!Number.isFinite(delta)) return;
          if (kind === "blood") {
            choiceState.d3AllocBlood = Math.max(
              0,
              Math.min(maxBloodNow, choiceState.d3AllocBlood + delta)
            );
          } else if (kind === "infect") {
            choiceState.d3AllocInfect = Math.max(
              0,
              Math.min(maxInfectNow, choiceState.d3AllocInfect + delta)
            );
          }
          rerender();
        });
      });

    panelEl
      .querySelector<HTMLButtonElement>("#cbt-d3-apply-btn")
      ?.addEventListener("click", () => {
        const curState = store.getState();
        const curActor = store.findUnitProfile(pending.actorUnitId);
        const side = curActor?.side ?? curState.activeSide ?? "south";
        const res = applyMatchAction(
          curState,
          {
            type: "resolve_special_choice",
            side,
            reactionId: pending.reactionId,
            choice: "d3_allocate",
            standUp: choiceState.d3AllocStandUp && alloc.canStandUp,
            removeBlood: choiceState.d3AllocBlood,
            removeInfection: choiceState.d3AllocInfect,
          },
          ruleset
        );
        if (!res.ok) {
          callbacks.onToast(`⛔ ${res.reason}`, "error");
          return;
        }
        choiceState.d3AllocReactionId = "";
        store.replaceMatchState(res.state);
        const remaining = extractUnitSpecialActions(
          res.state,
          ruleset,
          pending.actorUnitId
        ).filter((o) => o.enabled);
        if (
          remaining.length === 0 ||
          res.state.activeActivation?.unitId !== pending.actorUnitId
        ) {
          clearSpecialActionsSelection(sp);
        } else {
          sp.selectedId = remaining[0].actionId;
          sp.targetId = remaining[0].legalTargets[0]?.unitId ?? null;
        }
        callbacks.onToast(`★ ${res.summary}`, "success");
        callbacks.onActionResolved?.();
        rerender();
        callbacks.onTogglesChanged?.();
      });
    return;
  }

  // Compact single-row Trade Samples split allocator (`Scenario VIII: From Below`)
  if (pending.tradeAllocator) {
    const trade = pending.tradeAllocator;
    if (choiceState.tradeAllocReactionId !== pending.reactionId) {
      choiceState.tradeAllocReactionId = pending.reactionId;
      choiceState.tradeAllocSelfCount = trade.defaultSelfFinalCount;
    }
    const selfCount = Math.max(
      0,
      Math.min(trade.totalSamples, choiceState.tradeAllocSelfCount)
    );
    const allyCount = trade.totalSamples - selfCount;

    panelEl.classList.remove("hidden");
    panelEl.classList.add("is-bottom-bar");
    panelEl.innerHTML = `
        <div class="cbt-bar-row cbt-bar-main-row cbt-special-choice-row" data-pending-special-choice="scenario_trade_samples" data-trade-allocator="true">
          <span class="cbt-mode-badge mode-special">🧪 Trade Samples (${trade.totalSamples} total)</span>
          <div class="cbt-bar-stepper-cell" title="Samples kept by [${escapeHtml(
            trade.selfCode
          )}]">
            <span class="cbt-bar-lbl">[${escapeHtml(trade.selfCode)}]</span>
            <button type="button" class="step-btn" data-trade-step="-1" ${
              selfCount <= 0 ? "disabled" : ""
            }>−</button>
            <strong data-trade-val="self">${selfCount}</strong>
            <button type="button" class="step-btn" data-trade-step="1" ${
              selfCount >= trade.totalSamples ? "disabled" : ""
            }>+</button>
          </div>
          <span class="cbt-bar-status-pill is-info">↔ [${escapeHtml(
            trade.allyCode
          )}]: <strong>${allyCount}</strong></span>
          <div class="cbt-bar-actions-right">
            <button type="button" id="cbt-trade-apply-btn" class="cbt-roll-btn" data-sp-choice="trade_split">✓ Apply Trade</button>
          </div>
        </div>
      `;

    panelEl
      .querySelectorAll<HTMLButtonElement>("[data-trade-step]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const delta = Number(btn.dataset.tradeStep ?? "0");
          if (!Number.isFinite(delta)) return;
          choiceState.tradeAllocSelfCount = Math.max(
            0,
            Math.min(trade.totalSamples, selfCount + delta)
          );
          rerender();
        });
      });

    panelEl
      .querySelector<HTMLButtonElement>("#cbt-trade-apply-btn")
      ?.addEventListener("click", () => {
        const curState = store.getState();
        const curActor = store.findUnitProfile(pending.actorUnitId);
        const side = curActor?.side ?? curState.activeSide ?? "south";
        const res = applyMatchAction(
          curState,
          {
            type: "resolve_special_choice",
            side,
            reactionId: pending.reactionId,
            choice: "trade_split",
            tradeSelfFinalCount: selfCount,
          },
          ruleset
        );
        if (!res.ok) {
          callbacks.onToast(`⛔ ${res.reason}`, "error");
          return;
        }
        choiceState.tradeAllocReactionId = "";
        store.replaceMatchState(res.state);
        const remaining = extractUnitSpecialActions(
          res.state,
          ruleset,
          pending.actorUnitId
        ).filter((o) => o.enabled);
        if (
          remaining.length === 0 ||
          res.state.activeActivation?.unitId !== pending.actorUnitId
        ) {
          clearSpecialActionsSelection(sp);
        } else {
          sp.selectedId = remaining[0].actionId;
          sp.targetId = remaining[0].legalTargets[0]?.unitId ?? null;
        }
        callbacks.onToast(`🧪 ${res.summary}`, "success");
        callbacks.onActionResolved?.();
        rerender();
        callbacks.onTogglesChanged?.();
      });
    return;
  }

  const tierBadge =
    pending.outcome === "CRITICAL" ? "⚡ Critical" : "✓ Success";

  renderUnifiedPostRollChoiceBar(panelEl, choiceState, rerender, {
    reactionKey: `${pending.reactionId}:special:${pending.actionId}`,
    containerDataAttr: `data-pending-special-choice="${escapeHtml(
      pending.actionId
    )}"`,
    badgeText: `★ ${actor?.code ?? "UNIT"} • ${actionName}`,
    badgeClass: "cbt-mode-badge mode-special",
    outcomeBadgeText: tierBadge,
    outcomeBadgeClass:
      pending.outcome === "CRITICAL" ? "is-caution" : "is-good",
    rollBreakdown: pending.rollBreakdown ?? null,
    targetLabel: target ? `Target: [${target.code}] ${target.name}` : null,
    options: pending.options.map((opt) => ({
      id: opt.choiceId,
      label: opt.label,
      dataAttrs: { "sp-choice": opt.choiceId },
    })),
    defaultChoiceId: pending.options[0]?.choiceId ?? "",
    onApply: (selectedId) => {
      const choice = selectedId as SpecialChoiceOptionId;
      if (!choice) return;
      const curState = store.getState();
      const curActor = store.findUnitProfile(pending.actorUnitId);
      const side = curActor?.side ?? curState.activeSide ?? "south";
      const res = applyMatchAction(
        curState,
        {
          type: "resolve_special_choice",
          side,
          reactionId: pending.reactionId,
          choice,
        },
        ruleset
      );
      if (!res.ok) {
        callbacks.onToast(`⛔ ${res.reason}`, "error");
        return;
      }
      store.replaceMatchState(res.state);
      const remaining = extractUnitSpecialActions(
        res.state,
        ruleset,
        pending.actorUnitId
      ).filter((o) => o.enabled);
      if (
        remaining.length === 0 ||
        res.state.activeActivation?.unitId !== pending.actorUnitId
      ) {
        clearSpecialActionsSelection(sp);
      } else {
        sp.selectedId = remaining[0].actionId;
        sp.targetId = remaining[0].legalTargets[0]?.unitId ?? null;
      }
      callbacks.onToast(`★ ${res.summary}`, "success");
      callbacks.onActionResolved?.();
      rerender();
      callbacks.onTogglesChanged?.();
    },
  });
}

export function buildPendingRetreatFreeStrikePreview(
  store: EngineStore,
  rfs: RetreatFreeStrikeState
): CombatPreviewContext | null {
  const state = store.getState();
  const ruleset = store.getRuleset();
  const pending = getPendingRetreatFreeStrike(state);
  const strike = pending?.currentStrike;
  if (!pending || !strike) return null;

  const fsKey = `${pending.reactionId}:${pending.currentIndex}`;
  if (fsKey !== rfs.key) {
    rfs.key = fsKey;
    resetRetreatFsModifiers(rfs);
  }

  const fsActions = extractUnitCombatActions(state, ruleset, strike.strikerId, {
    freeStrikeOnly: true,
  });
  const action =
    fsActions.find((a) => a.actionKey === strike.actionKey && a.enabled) ??
    selectBestFreeStrikeAction(
      state,
      ruleset,
      strike.strikerId,
      pending.retreatingUnitId
    );
  if (!action) return null;

  const toggles: CombatAttackToggles = {
    attackerBlessingSpent: rfs.strikerBless,
    attackerBloodSpentByOpponent: rfs.strikerBlood,
    attackerInfectionSpentByOpponent: rfs.strikerInfect,
    manualActionDiceMod: rfs.manualActD,
    spendTargetBlood: rfs.targetBlood,
    extraBloodDiceSpent: rfs.targetBlood,
    spendTargetInfection: rfs.targetInfect,
    extraInfectionDiceSpent: rfs.targetInfect,
    spendTargetBlessings: rfs.targetBless,
    targetBlessingSpent: rfs.targetBless,
    useBloodbath: rfs.useBloodbath,
    manualInjuryDiceMod: rfs.manualInjD,
    manualFlatInjuryMod: rfs.manualFlat,
    manualInjuryFlatMod: rfs.manualFlat,
  };

  return buildCombatPreviewContext({
    state,
    ruleset,
    attackerId: strike.strikerId,
    action,
    targetUnitId: pending.retreatingUnitId,
    toggles,
    subAttackIndex: strike.subAttackIndex,
  });
}

export function resolvePendingRetreatFreeStrikeAction(
  store: EngineStore,
  callbacks: CombatPanelCallbacks,
  rfs: RetreatFreeStrikeState,
  rerender: () => void
): boolean {
  const state = store.getState();
  const ruleset = store.getRuleset();
  const pending = getPendingRetreatFreeStrike(state);
  if (!pending) return false;

  const manualActionDice = rfs.showManual
    ? parseManualDiceCsv(rfs.manualActCsv)
    : null;
  const manualInjuryDice = rfs.showManual
    ? parseManualDiceCsv(rfs.manualInjCsv)
    : null;

  const res = applyMatchAction(
    state,
    {
      type: "resolve_retreat_free_strike",
      side: pending.awaitingSide,
      reactionId: pending.reactionId,
      ...(rfs.strikerBless > 0 ? { attackerBlessingSpent: rfs.strikerBless } : {}),
      ...(rfs.strikerBlood > 0
        ? { attackerBloodSpentByOpponent: rfs.strikerBlood }
        : {}),
      attackerInfectionSpentByOpponent: rfs.strikerInfect,
      ...(rfs.manualActD !== 0 ? { manualActionDiceMod: rfs.manualActD } : {}),
      ...(rfs.targetBlood > 0 ? { spendTargetBlood: rfs.targetBlood } : {}),
      spendTargetInfection: rfs.targetInfect,
      ...(rfs.targetBless > 0 ? { spendTargetBlessings: rfs.targetBless } : {}),
      ...(rfs.useBloodbath ? { useBloodbath: true } : {}),
      ...(rfs.manualInjD !== 0 ? { manualInjuryDiceMod: rfs.manualInjD } : {}),
      ...(rfs.manualFlat !== 0 ? { manualFlatInjuryMod: rfs.manualFlat } : {}),
      ...(manualActionDice ? { manualActionDice } : {}),
      ...(manualInjuryDice ? { manualInjuryDice } : {}),
    },
    ruleset
  );
  if (!res.ok) {
    callbacks.onToast(`⛔ ${res.reason}`, "error");
    return false;
  }

  resetRetreatFsModifiers(rfs);
  store.replaceMatchState(res.state);
  const halted =
    getPendingRetreatFreeStrike(res.state) === null &&
    res.state.activeActivation?.unitId !== pending.retreatingUnitId;
  callbacks.onToast(
    halted ? `💀 ${res.summary}` : `⚔ ${res.summary}`,
    halted ? "error" : "info"
  );
  callbacks.onActionResolved?.();
  rerender();
  callbacks.onTogglesChanged?.();
  return true;
}

export function cancelPendingRetreatFreeStrikeAction(
  store: EngineStore,
  callbacks: CombatPanelCallbacks,
  rfs: RetreatFreeStrikeState,
  rerender: () => void
): boolean {
  const state = store.getState();
  const ruleset = store.getRuleset();
  const pending = getPendingRetreatFreeStrike(state);
  if (!pending || pending.anyRollMade) return false;

  const res = applyMatchAction(
    state,
    {
      type: "cancel_retreat_free_strike",
      side: pending.retreatingSide,
      reactionId: pending.reactionId,
    },
    ruleset
  );
  if (!res.ok) {
    callbacks.onToast(`⛔ ${res.reason}`, "error");
    return false;
  }

  rfs.key = "";
  resetRetreatFsModifiers(rfs);
  callbacks.onResetCombatFxNonces?.();
  store.replaceMatchState(res.state);
  callbacks.onToast(`↩ ${res.summary}`, "info");
  rerender();
  callbacks.onTogglesChanged?.();
  return true;
}

export function renderPendingRetreatFreeStrikeBar(
  ctx: {
    panelEl: HTMLDivElement;
    store: EngineStore;
    callbacks: CombatPanelCallbacks;
    rfs: RetreatFreeStrikeState;
    resolvePendingRetreatFreeStrike: () => boolean;
    cancelPendingRetreatFreeStrike: () => boolean;
    rerender: () => void;
  },
  state: MatchState,
  pending: PendingRetreatFreeStrikeInfo
): void {
  const {
    panelEl,
    store,
    callbacks,
    rfs,
    resolvePendingRetreatFreeStrike,
    cancelPendingRetreatFreeStrike,
    rerender,
  } = ctx;
  const ruleset = store.getRuleset();
  const strike = pending.currentStrike;
  if (!strike) return;

  const fsKey = `${pending.reactionId}:${pending.currentIndex}`;
  if (fsKey !== rfs.key) {
    rfs.key = fsKey;
    resetRetreatFsModifiers(rfs);
  }

  const strikerProf = store.findUnitProfile(strike.strikerId);
  const strikerState = state.units[strike.strikerId];
  const retProf = store.findUnitProfile(pending.retreatingUnitId);
  const retState = state.units[pending.retreatingUnitId];
  if (!strikerProf || !strikerState || !retProf || !retState) return;

  // Clamp live marker spends against current striker / retreater marker counts
  const rfsOppIsHuman = resolveSideController(state, retProf.side) === "human";
  const strikerBlessMax = strikerState.markers.blessing ?? 0;
  const strikerPools = getOpponentSpendableSuccessRollPools({
    state,
    profile: strikerProf,
    uState: strikerState,
    catalog: ruleset.catalog,
    isMeleeAttack: true,
  });
  const strikerBloodMax = rfsOppIsHuman ? strikerPools.bloodMax : 0;
  const strikerInfectMax = rfsOppIsHuman ? strikerPools.infectionMax : 0;
  const oppOverindulgence = sideHasOverindulgence(
    state,
    ruleset.catalog,
    retProf.side
  );
  rfs.strikerBless = Math.max(0, Math.min(strikerBlessMax, rfs.strikerBless));
  rfs.strikerBlood = clampOverindulgenceEnemyBloodSpend(
    rfs.strikerBlood,
    strikerBloodMax,
    oppOverindulgence
  );
  rfs.strikerInfect = Math.max(
    0,
    Math.min(strikerInfectMax, rfs.strikerInfect)
  );

  const retDown = retState.flags.includes("down");
  const bgDiscount = getBlackGrailBloodbathDiscount(
    strikerProf,
    ruleset.catalog
  );
  const bbCost = getBloodbathMarkerCost(retDown, bgDiscount);
  const retPool = getTargetInjuryMarkerPool(
    retProf,
    retState,
    ruleset.catalog,
    bbCost,
    rfs.useBloodbath
  );
  if (rfs.useBloodbath && !retPool.bloodbathAvailable) {
    rfs.useBloodbath = false;
  }
  const retMaxBlood = retPool.maxExtraBloodDice;
  const retMaxInfect = retPool.maxExtraInfectionDice;
  const retBlessMax = retState.markers.blessing ?? 0;
  rfs.targetBlood = Math.max(0, Math.min(retMaxBlood, rfs.targetBlood));
  rfs.targetInfect = Math.max(0, Math.min(retMaxInfect, rfs.targetInfect));
  rfs.targetBless = Math.max(0, Math.min(retBlessMax, rfs.targetBless));
  const rfsBbLabel = formatBloodbathMixLabel(retPool, bbCost, "3D6");

  const preview = buildPendingRetreatFreeStrikePreview(store, rfs);
  const odds = preview?.odds;
  const oddsBadgeHtml = odds
    ? `<span class="cbt-bar-status-pill is-info" data-rfs-odds>Hit ${formatOddsPercent(
        odds.action.hitProb
      )} • Down ${formatOddsPercent(odds.downProb)} • Kill ${formatOddsPercent(
        odds.outOfActionProb
      )}</span>`
    : "";

  const secondSwingTerm =
    strike.subAttackIndex >= 2
      ? preview?.actionModifiers.find(
          (m) =>
            m.value < 0 &&
            (/off-hand/i.test(m.label) || /champion/i.test(m.label))
        ) ?? null
      : null;
  const secondSwingHtml = secondSwingTerm
    ? `<span class="cbt-bar-status-pill is-warn" data-rfs-second-swing>${escapeHtml(
        secondSwingTerm.label
      )} ${secondSwingTerm.value}D</span>`
    : "";

  const weaponDisplay =
    strike.subAttackTotal > 1
      ? `${strike.weaponLabel} (${strike.subAttackIndex}/${strike.subAttackTotal})`
      : strike.weaponLabel;
  const stepDisplay = `${pending.currentIndex + 1}/${pending.totalStrikes}`;
  const cancelDisabled = pending.anyRollMade;

  const physRowHtml = rfs.showManual
    ? `
        <div class="cbt-bar-substrip cbt-bar-phys-strip">
          <span class="cbt-bar-lbl">🎲 Physical D6s</span>
          <input type="text" id="cbt-rfs-man-act-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Action D6s (e.g. 5,4)" value="${escapeHtml(
            rfs.manualActCsv
          )}" />
          <input type="text" id="cbt-rfs-man-inj-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Injury D6s (e.g. 6,3)" value="${escapeHtml(
            rfs.manualInjCsv
          )}" />
        </div>
      `
    : "";

  const strikerIsDownPenalty = Boolean(
    strikerState.flags.includes("down") &&
      !unitHasGures(strikerProf, ruleset.catalog)
  );
  const strikerCodeDisplay = strikerIsDownPenalty
    ? `${strikerProf.code} ↓ (-1D)`
    : strikerProf.code;

  panelEl.classList.remove("hidden");
  panelEl.classList.add("is-bottom-bar");
  panelEl.innerHTML = `
      <div class="cbt-bar-row cbt-bar-row-1 cbt-rfs-row-1" data-pending-retreat-free-strike="${escapeHtml(
        pending.reactionId
      )}">
        <span class="cbt-mode-badge mode-freestrike" data-rfs-header>⚠ Free Strike (${stepDisplay}): [${escapeHtml(
          strikerCodeDisplay
        )}] ${escapeHtml(weaponDisplay)} → [${escapeHtml(retProf.code)}]</span>
        ${oddsBadgeHtml}
        ${secondSwingHtml}
        <button type="button" id="cbt-rfs-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
          rfs.showManual ? "primary-mini" : ""
        }" title="Enter physical tabletop D6 rolls manually">🎲 Physical Dice</button>
        <div class="cbt-bar-row1-right">
          <button type="button" id="cbt-rfs-roll-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta" title="Roll queued Free Strike (${stepDisplay})">🎲 Roll Free Strike (${stepDisplay})</button>
          <button type="button" id="cbt-rfs-cancel-btn" class="mini-btn cbt-bar-close-btn" ${
            cancelDisabled ? "disabled" : ""
          } title="${
            cancelDisabled
              ? "Cannot cancel Retreat after a Free Strike roll has been made"
              : "Cancel Retreat before rolling Free Strikes (Move/Retreat stays unspent)"
          }">✕ Cancel Retreat</button>
        </div>
      </div>
      <div class="cbt-bar-row cbt-bar-row-2 cbt-rfs-row-2">
        <div class="cbt-bar-step-group" title="Success Roll Modifiers">
          <div class="cbt-bar-stepper-cell" title="Spend Striker Blessing Markers (+1D each, max ${strikerBlessMax})">
            <span class="cbt-bar-lbl">Striker Bless (+1D) <em>/${strikerBlessMax}</em></span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-atk-bless",
              min: 0,
              max: strikerBlessMax,
              value: rfs.strikerBless,
            })}
          </div>
          ${
            rfsOppIsHuman
              ? `
                <div class="opp-spend-group" data-opp-spend-group="rfs" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                  <span class="opp-spend-tag">Opponent:</span>
                  <div class="cbt-bar-stepper-cell" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${strikerBloodMax})">
                    <span class="cbt-bar-lbl">🩸 Blood (−1D) <em>/${strikerBloodMax}</em></span>
                    ${renderDarkStepperHtml({
                      id: "cbt-rfs-atk-blood",
                      min: 0,
                      max: strikerBloodMax,
                      value: rfs.strikerBlood,
                    })}
                  </div>
                  ${
                    strikerInfectMax > 0
                      ? `
                        <div class="cbt-bar-stepper-cell is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${strikerInfectMax})">
                          <span class="cbt-bar-lbl">☣ Infect (−1D) <em>/${strikerInfectMax}</em></span>
                          ${renderDarkStepperHtml({
                            id: "cbt-rfs-atk-infect",
                            min: 0,
                            max: strikerInfectMax,
                            value: rfs.strikerInfect,
                          })}
                        </div>
                      `
                      : ""
                  }
                </div>
              `
              : ""
          }
          <div class="cbt-bar-stepper-cell" title="Manual Action ±DICE">
            <span class="cbt-bar-lbl">±ActD</span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-man-actd",
              min: -6,
              max: 6,
              value: rfs.manualActD,
            })}
          </div>
        </div>
        <span class="cbt-bar-vsep" aria-hidden="true"></span>
        <div class="cbt-bar-step-group" title="Injury Roll Modifiers">
          <div class="cbt-bar-stepper-cell" title="Spend Retreater Blood Markers (+1 Injury Dice each, max ${retMaxBlood})">
            <span class="cbt-bar-lbl">🩸 Blood (+1 InjD) <em>/${retMaxBlood}</em></span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-tgt-blood",
              min: 0,
              max: retMaxBlood,
              value: rfs.targetBlood,
            })}
          </div>
          ${
            retPool.infection > 0 && !retPool.infectionExtraBlocked
              ? `
                <div class="cbt-bar-stepper-cell is-infection-stepper" title="Spend Retreater Infection Markers (+1 Injury Dice each, max ${retMaxInfect})">
                  <span class="cbt-bar-lbl">☣ Infect (+1 InjD) <em>/${retMaxInfect}</em></span>
                  ${renderDarkStepperHtml({
                    id: "cbt-rfs-tgt-infect",
                    min: 0,
                    max: retMaxInfect,
                    value: rfs.targetInfect,
                  })}
                </div>
              `
              : ""
          }
          <div class="cbt-bar-stepper-cell" title="Spend Retreater Blessing Markers (−1 Injury Dice each, max ${retBlessMax})">
            <span class="cbt-bar-lbl">✦ Bless (−1 InjD) <em>/${retBlessMax}</em></span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-tgt-bless",
              min: 0,
              max: retBlessMax,
              value: rfs.targetBless,
            })}
          </div>
          <button type="button" id="cbt-rfs-bloodbath" class="mini-chip ${
            rfs.useBloodbath ? "active" : ""
          }" ${retPool.bloodbathAvailable ? "" : "disabled"} title="${
            retPool.bloodbathAvailable
              ? `Bloodbath: spend ${bbCost} Blood+Infection on [${retProf.code}] → 3D6 Injury`
              : `Bloodbath requires ${bbCost} Blood+Infection on [${retProf.code}]`
          }">🩸 ${escapeHtml(rfsBbLabel)}</button>
          <div class="cbt-bar-stepper-cell" title="Manual Injury ±DICE">
            <span class="cbt-bar-lbl">±InjD</span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-man-injd",
              min: -6,
              max: 6,
              value: rfs.manualInjD,
            })}
          </div>
          <div class="cbt-bar-stepper-cell" title="Manual Flat Injury Modifier">
            <span class="cbt-bar-lbl">±Flat</span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-man-flat",
              min: -6,
              max: 6,
              value: rfs.manualFlat,
            })}
          </div>
        </div>
      </div>
      ${physRowHtml}
    `;

  const bindStepperNumber = (id: string, apply: (val: number) => void): void => {
    panelEl
      .querySelector<HTMLInputElement>(`#${id}`)
      ?.addEventListener("change", (e) => {
        const raw = Number.parseInt((e.target as HTMLInputElement).value, 10);
        apply(Number.isFinite(raw) ? raw : 0);
        rerender();
        callbacks.onTogglesChanged?.();
      });
  };

  bindStepperNumber("cbt-rfs-atk-bless", (v) => {
    rfs.strikerBless = Math.max(0, Math.min(strikerBlessMax, v));
  });
  bindStepperNumber("cbt-rfs-atk-blood", (v) => {
    rfs.strikerBlood = Math.max(0, Math.min(strikerBloodMax, v));
  });
  bindStepperNumber("cbt-rfs-atk-infect", (v) => {
    rfs.strikerInfect = Math.max(0, Math.min(strikerInfectMax, v));
  });
  bindStepperNumber("cbt-rfs-man-actd", (v) => {
    rfs.manualActD = Math.max(-6, Math.min(6, v));
  });
  bindStepperNumber("cbt-rfs-tgt-blood", (v) => {
    rfs.targetBlood = Math.max(0, Math.min(retMaxBlood, v));
  });
  bindStepperNumber("cbt-rfs-tgt-infect", (v) => {
    rfs.targetInfect = Math.max(0, Math.min(retMaxInfect, v));
  });
  bindStepperNumber("cbt-rfs-tgt-bless", (v) => {
    rfs.targetBless = Math.max(0, Math.min(retBlessMax, v));
  });
  bindStepperNumber("cbt-rfs-man-injd", (v) => {
    rfs.manualInjD = Math.max(-6, Math.min(6, v));
  });
  bindStepperNumber("cbt-rfs-man-flat", (v) => {
    rfs.manualFlat = Math.max(-6, Math.min(6, v));
  });

  panelEl
    .querySelectorAll<HTMLButtonElement>(".cbt-step-arrow[data-stepper-target]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.dataset.stepperTarget;
        const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
        if (!targetId) return;
        const input = panelEl.querySelector<HTMLInputElement>(`#${targetId}`);
        if (!input || input.disabled) return;
        const min = readInputBoundAttr(input, "min");
        const max = readInputBoundAttr(input, "max");
        const step = readInputBoundAttr(input, "step");
        const cur = Number.parseFloat(input.value);
        const next = stepDarkStepperValue(
          Number.isFinite(cur) ? cur : 0,
          dir,
          min,
          max,
          step
        );
        if (next === cur) return;
        input.value = String(next);
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-rfs-bloodbath")
    ?.addEventListener("click", () => {
      if (!retPool.bloodbathAvailable) return;
      rfs.useBloodbath = !rfs.useBloodbath;
      rerender();
      callbacks.onTogglesChanged?.();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-rfs-toggle-manual")
    ?.addEventListener("click", () => {
      rfs.showManual = !rfs.showManual;
      rerender();
    });

  panelEl
    .querySelector<HTMLInputElement>("#cbt-rfs-man-act-csv")
    ?.addEventListener("input", (e) => {
      rfs.manualActCsv = (e.target as HTMLInputElement).value;
    });

  panelEl
    .querySelector<HTMLInputElement>("#cbt-rfs-man-inj-csv")
    ?.addEventListener("input", (e) => {
      rfs.manualInjCsv = (e.target as HTMLInputElement).value;
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-rfs-roll-btn")
    ?.addEventListener("click", () => {
      resolvePendingRetreatFreeStrike();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-rfs-cancel-btn")
    ?.addEventListener("click", () => {
      cancelPendingRetreatFreeStrike();
    });
}
