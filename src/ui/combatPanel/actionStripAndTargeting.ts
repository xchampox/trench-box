import { getBloodbathMarkerCost } from "../../engine/combat";
import { formatOddsPercent } from "../../engine/diceOdds";
import { isUnitNonBlocking } from "../../engine/geometry";
import type { EngineStore } from "../../engine/state";
import type {
  CombatTargetingState,
  MatchState,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  buildAffectedTargetInjuryPreviews,
  buildCombatPreviewContext,
  clampOverindulgenceEnemyBloodSpend,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  filterCombatActionsForMenuGroup,
  getBlackGrailBloodbathDiscount,
  getEligibleSinDonors,
  getEngagedOpposingUnits,
  getLockedTenderiserMaulState,
  getOpponentSpendableSuccessRollPools,
  getSilverDiceRemaining,
  getTargetInjuryMarkerPool,
  hasBrandOfMolochFreeSpell,
  isSupplyRaidMatch,
  listAttackableSupplyCachesForUnit,
  listLyingKnifeCopyableKeywords,
  resolveEffectiveTenderiserMaulMode,
  resolveSideController,
  sideHasOverindulgence,
  unitBlocksOpponentBloodSpendOnAttack,
  validateSupplyCacheAttackTarget,
  type AffectedTargetInjuryPreview,
  type CombatAttackToggles,
  type PendingManualLedgeCheck,
  type PerTargetInjuryModifiers,
  type UnitCombatActionOption,
  type UnitSpecialActionKey,
} from "../../rulesets/v1_0";
import {
  buildStep2InjuryModifierChips,
  formatFlatInjurySummary,
  partitionCombatModifiers,
  renderModifierChipsHtml,
  renderModifierRowsHtml,
} from "../combatModifierChips";
import {
  bindSinDonorChipEvents,
  getTotalSinAllocated,
  isSinAllocationComplete,
  reconcileSinDonorQueue,
  renderSinDonorChipsHtml,
  seedFrontlineSinQueue,
  stripTrailingSinCostSuffix,
  topUpDeltaSinQueue,
  type SinDonorQueueState,
} from "../sinDonorChips";
import {
  bindMultiTargetScrollCue,
  computeDarkStepperBoundsState,
  escapeHtml,
  readInputBoundAttr,
  renderDarkStepperHtml,
  renderMultiTargetScrollSectionHtml,
  shouldDefaultGroundTargetMode,
  stepDarkStepperValue,
  syncStepperArrowStates,
  type CombatPanelCallbacks,
} from "./types";

export interface CombatSinRenderContext {
  attackerSinDonors: ReturnType<typeof getEligibleSinDonors>;
  spellBaseSinCost: number;
  activeBlackHeartSin: number;
  activeBloodMagicSin: number;
  totalAttackerSinCost: number;
  maxAttackerSinCost: number;
  defenderSinDonors: ReturnType<typeof getEligibleSinDonors>;
  activeSerpentSin: number;
  oracleCloakActive: boolean;
}

export interface CombatActionStripTransientState {
  toggles: CombatAttackToggles;
  perTargetModifiers: Record<string, PerTargetInjuryModifiers>;
  attackerSinAlloc: Record<string, number>;
  attackerSinQueue: SinDonorQueueState;
  attackerSinSeeded: boolean;
  defenderSerpentSinAlloc: Record<string, number>;
  defenderSerpentSinQueue: SinDonorQueueState;
  defenderSerpentSinSeeded: boolean;
  defenderOracleSinAlloc: Record<string, number>;
  defenderOracleSinQueue: SinDonorQueueState;
  defenderOracleSinSeeded: boolean;
  scatterAngleDeg: number;
  mortalSufferingCount: number;
  mortalSufferingRecipientId: string;
  perversionStripCount: number;
  oracleBeastCloakUsed: boolean;
  tormentorPullInches: number;
  showManualDiceInputs: boolean;
  manualRedirectDieText: string;
  manualActionDiceText: string;
  manualInjuryDiceText: string;
  pendingManualLedgeChecks: PendingManualLedgeCheck[];
  manualLedgeSaveByUnit: Record<string, string>;
  manualLedgeFallInjByUnit: Record<string, string>;
  swingingAttackedTargetIds: string[];
  activeDeckUnitId: string | null;
  lastAffectedTargetIds: string[];
}

export interface CombatActionStripRenderContext {
  panelEl: HTMLDivElement;
  store: EngineStore;
  callbacks: CombatPanelCallbacks;
  bottomBarMounted: boolean;
  docked: boolean;
  panelDragClamp: () => void;
  specialActionsAttackerId: string | null;
  ui: CombatActionStripTransientState;
  setActiveDeckUnitId: (unitId: string | null) => void;
  close: () => boolean;
  openSpecialActionsForUnit: (
    attackerId: string,
    preferredActionId?: UnitSpecialActionKey
  ) => boolean;
  resetTogglesForNewAction: () => void;
  handleResolveAttack: () => void;
  rerender: () => void;
  onShowingTaediumUnitId: (unitId: string | null) => void;
}

export function renderCombatActionPanel(
  ctx: CombatActionStripRenderContext,
  input: {
    state: MatchState;
    ct: CombatTargetingState;
    attacker: UnitProfile;
    atkState: UnitState;
    allActions: UnitCombatActionOption[];
    action: UnitCombatActionOption;
  }
): void {
  const { panelEl, store, callbacks, ui, bottomBarMounted, docked } = ctx;
  const { state, ct, attacker, atkState, allActions, action } = input;
  const ruleset = store.getRuleset();

  // Build candidate target dropdown list
  const allBoardUnits = [
    ...state.rosters.south.profiles,
    ...state.rosters.north.profiles,
  ].filter(
    (p) =>
      p.id !== ct.attackerId &&
      state.units[p.id] &&
      !isUnitNonBlocking(state.units[p.id], ruleset.statusFlags) &&
      (action.isNecroticGaze
        ? true
        : action.actionMode === "torture"
        ? p.side === attacker.side
        : p.side !== attacker.side)
  );

  const subIdxForRender = ct.subAttackIndex ?? 1;
  const renderMaulState = action.isTenderiserMaul
    ? resolveEffectiveTenderiserMaulMode({
        state,
        attackerId: ct.attackerId,
        requestedMode: ui.toggles.tenderiserMaulMode,
        subAttackIndex: subIdxForRender,
      })
    : null;
  if (renderMaulState?.locked) {
    ui.toggles.tenderiserMaulMode = renderMaulState.mode;
  }
  const renderAlreadyHitSet = new Set<string>(
    renderMaulState
      ? [...renderMaulState.attackedTargetIds, ...ui.swingingAttackedTargetIds]
      : []
  );
  const maulModeLocked = Boolean(
    renderMaulState?.locked || subIdxForRender > 1
  );
  const multiShotModeLocked = subIdxForRender > 1;

  const preview = action.isCharmOfAcedia
    ? null
    : buildCombatPreviewContext({
        state,
        ruleset,
        attackerId: ct.attackerId,
        action,
        targetUnitId: ct.lockedTargetUnitId,
        targetPoint: ct.lockedTargetPoint,
        toggles: {
          ...ui.toggles,
          ...(renderMaulState
            ? {
                tenderiserMaulMode: renderMaulState.mode,
                alreadyAttackedTargetIds: [...renderAlreadyHitSet],
              }
            : {}),
          perTargetModifiers: ui.perTargetModifiers,
          oracleBeastCloakPreview: ui.oracleBeastCloakUsed,
          previousTargetId: ct.previousTargetId ?? null,
          lockedSameTargetId: ct.lockedSameTargetId ?? null,
        },
        subAttackIndex: subIdxForRender,
      });

  const affectedTargetRows: AffectedTargetInjuryPreview[] = preview
    ? preview.affectedTargets ??
      buildAffectedTargetInjuryPreviews({
        state,
        ruleset,
        preview,
        perTargetModifiers: ui.perTargetModifiers,
        toggles: ui.toggles,
        oracleBeastCloakUsed: ui.oracleBeastCloakUsed,
      })
    : [];

  ui.lastAffectedTargetIds = affectedTargetRows.map((r) => r.unitId);
  if (ui.lastAffectedTargetIds.length === 0) {
    ui.activeDeckUnitId = null;
  } else if (
    !ui.activeDeckUnitId ||
    !ui.lastAffectedTargetIds.includes(ui.activeDeckUnitId)
  ) {
    ui.activeDeckUnitId = ui.lastAffectedTargetIds[0];
  }

  // Keep stored per-target modifiers clamped to live capacities for currently affected targets
  for (const row of affectedTargetRows) {
    if (ui.perTargetModifiers[row.unitId]) {
      ui.perTargetModifiers[row.unitId] = { ...row.clampedModifiers };
    }
  }

  const renderPerTargetRowHtml = (
    row: AffectedTargetInjuryPreview,
    _idx: number
  ): string => {
    const uid = row.unitId;
    const statusSuffix = `${row.isDown ? " ↓" : ""}${
      row.hasUnspentTough ? " 🛡" : ""
    }`;
    const badgeHtml = row.isFriendlyToAttacker
      ? `<span class="cbt-target-badge is-friendly" data-cbt-target-badge="${escapeHtml(
          uid
        )}" title="Friendly unit caught in blast/splash: [${escapeHtml(
          row.profile.code
        )}] ${escapeHtml(row.profile.name)}">⚠ [${escapeHtml(
          row.profile.code
        )} • FRIENDLY${statusSuffix}]</span>`
      : `<span class="cbt-target-badge side-${
          row.profile.side
        }" data-cbt-target-badge="${escapeHtml(uid)}" title="[${escapeHtml(
          row.profile.code
        )}] ${escapeHtml(row.profile.name)}${row.isDown ? " (Down)" : ""}${
          row.hasUnspentTough ? " (TOUGH unspent)" : ""
        }">[🎯 ${escapeHtml(row.profile.code)}${statusSuffix}]</span>`;

    const isMuradSplashDown = Boolean(
      action.isMuradBombard && !row.getsDirectOrScatterBaseHitBonus
    );
    const odds = row.conditionalInjuryOdds;
    const downPct = formatOddsPercent(odds.downProb);
    const killPct = formatOddsPercent(odds.outOfActionProb);
    const minorPct = formatOddsPercent(odds.minorHitProb);
    const flatSummary = formatFlatInjurySummary(row.defense);
    const oddsTitle = isMuradSplashDown
      ? `Echoing Blast Splash on [${row.profile.code}]: Taken Down (No Injury Roll)`
      : `Conditional-on-Hit Injury Odds for [${row.profile.code}]: Minor ${minorPct} • Down ${downPct}${
          row.hasUnspentTough
            ? ` (incl. Strip Tough ${formatOddsPercent(odds.stripToughProb)})`
            : ""
        } • Kill ${killPct} (${odds.poolSize}D6 keep ${
          odds.keepCount
        }, ${flatSummary})`;
    const rowPassiveChips = isMuradSplashDown
      ? []
      : buildStep2InjuryModifierChips({
          action,
          defense: row.defense,
          isCrit: false,
          isDirectOrScatterBase: row.getsDirectOrScatterBaseHitBonus,
          isBurningInferno3Sin: Boolean(
            action.isBurningInferno && (action.sinCostFixed ?? 0) >= 3
          ),
        });
    const rowChipsHtml = isMuradSplashDown
      ? `<span class="cbt-bar-status-pill is-caution">⬇ Echoing Blast Splash — Taken Down (No Injury Roll)</span>`
      : rowPassiveChips.length > 0
      ? `<span class="cbt-pt-flat-chips" data-pt-flat-chips="${escapeHtml(
          uid
        )}">${renderModifierChipsHtml(rowPassiveChips)}</span>`
      : "";

    const isDeckActive = uid === ui.activeDeckUnitId;
    return `
        <div class="cbt-target-row${
          row.isFriendlyToAttacker ? " is-friendly" : ""
        }${isDeckActive ? " is-deck-active" : ""}" data-cbt-target-row="${escapeHtml(
      uid
    )}" data-cbt-target-code="${escapeHtml(row.profile.code)}">
          ${badgeHtml}
          <div class="cbt-target-controls">
            ${rowChipsHtml}
          </div>
          <span class="cbt-target-odds-pill" data-pt-odds="${escapeHtml(
            uid
          )}" title="${escapeHtml(oddsTitle)}">${
      isMuradSplashDown
        ? "Down 100% (No Injury Roll)"
        : `Down ${downPct} • Kill ${killPct}`
    }</span>
        </div>
      `;
  };

  const actionHasInjuryRoll =
    !action.isCharmOfAcedia &&
    action.actionMode !== "torture" &&
    !action.isRainingBlood &&
    !action.isDispassionateGaze;

  const isAutoSuccessAttack = Boolean(
    action.rollKind === "auto_success" ||
      preview?.effectiveRollKind === "auto_success" ||
      action.isGasCenserCloud
  );
  const showStep1TargetSummaryStrip =
    actionHasInjuryRoll &&
    (affectedTargetRows.length > 1 ||
      isAutoSuccessAttack ||
      Boolean(ct.lockedTargetPoint) ||
      action.parsed.blastRadiusInches > 0);

  const perTargetSectionHtml = !showStep1TargetSummaryStrip
    ? ""
    : affectedTargetRows.length === 0
    ? ct.lockedTargetPoint ||
      (action.parsed.blastRadiusInches > 0 && Boolean(preview?.blastPreview))
      ? `<div class="cbt-targets-section is-empty"><span class="cbt-target-empty">No models inside blast radius</span></div>`
      : ""
    : renderMultiTargetScrollSectionHtml(
        affectedTargetRows.map((r, i) => renderPerTargetRowHtml(r, i)).join(""),
        affectedTargetRows.length
      );

  const subIdx = subIdxForRender;
  const subTotal =
    subIdx > 1
      ? ct.subAttackTotal ?? subIdx
      : renderMaulState
      ? renderMaulState.mode === "swinging"
        ? Math.max(1, getEngagedOpposingUnits(state, ruleset, ct.attackerId).length)
        : 1
      : action.canExcruciate && ui.toggles.useExcruciate
      ? 2
      : action.canAutocannonFullAuto && ui.toggles.useAutocannonFullAuto
      ? 5
      : ct.subAttackTotal ?? action.subAttackCount;

  // Collapse separate Burning Inferno (1/2/3 Sin) entries into one clean synced dropdown option
  const isSpecialCombatSession =
    ctx.specialActionsAttackerId === ct.attackerId &&
    (ct.actionMode === "torture" || Boolean(action.isTrampleAction));
  const activeSpecialSessionId =
    ct.actionMode === "torture" ? "torture" : "trample";
  const specialSessionOptions = isSpecialCombatSession
    ? extractUnitSpecialActions(state, ruleset, ct.attackerId)
    : [];
  const burningInfernoActions = allActions.filter((a) => a.isBurningInferno);
  let emittedBurningInfernoOption = false;
  const actionOptionsHtml = isSpecialCombatSession
    ? specialSessionOptions
        .map(
          (opt) =>
            `<option value="special:${escapeHtml(opt.actionId)}" ${
              opt.actionId === activeSpecialSessionId ? "selected" : ""
            }>${escapeHtml(opt.dropdownLabel)}${
              opt.usedThisActivation
                ? " [Used]"
                : !opt.enabled && opt.lockReason
                ? ` [${escapeHtml(opt.lockReason)}]`
                : ""
            }</option>`
        )
        .join("")
    : allActions
        .map((a) => {
          if (a.isBurningInferno) {
            if (emittedBurningInfernoOption) return "";
            emittedBurningInfernoOption = true;
            const selectedBi = action.isBurningInferno
              ? action
              : burningInfernoActions.find((b) => b.enabled) ??
                burningInfernoActions[0] ??
                a;
            const anyEnabled = burningInfernoActions.some((b) => b.enabled);
            const lockReason =
              !anyEnabled && selectedBi.disabledReason
                ? ` — ${escapeHtml(selectedBi.disabledReason)}`
                : "";
            return `<option value="${escapeHtml(selectedBi.actionKey)}" ${
              action.isBurningInferno ? "selected" : ""
            } ${!anyEnabled ? "disabled" : ""}>[SPELL] Burning Inferno (1–3 Sin — BLAST 1"–3")${lockReason}</option>`;
          }
          const sourceSuffix =
            a.sourceLabel &&
            !a.label.toLowerCase().includes(a.sourceLabel.toLowerCase())
              ? ` • via ${a.sourceLabel}`
              : "";
          return `<option value="${escapeHtml(a.actionKey)}" ${
            a.actionKey === action.actionKey ? "selected" : ""
          } ${!a.enabled ? "disabled" : ""}>[${a.actionMode
            .toUpperCase()
            .replace("_", " ")}] ${escapeHtml(a.label)}${escapeHtml(
            sourceSuffix
          )}${
            !a.enabled && a.disabledReason
              ? ` — ${escapeHtml(a.disabledReason)}`
              : ""
          }</option>`;
        })
        .join("");

  const activeBiTier: 1 | 2 | 3 =
    action.sinCostFixed === 2 ? 2 : action.sinCostFixed === 3 ? 3 : 1;
  const biCastLocked =
    action.isBurningInferno &&
    burningInfernoActions.length > 0 &&
    burningInfernoActions.every(
      (b) =>
        !b.enabled &&
        Boolean(b.disabledReason) &&
        !/Requires \d+ SIN/i.test(b.disabledReason!)
    );
  const burningInfernoTierHtml = action.isBurningInferno
    ? `
        <div class="segmented-group cbt-bi-tier-group" role="group" aria-label="Burning Inferno Sin Tier">
          <button type="button" class="seg-btn cbt-bi-tier-btn ${
            activeBiTier === 1 ? "active" : ""
          }" data-cbt-bi-tier="1" ${
        biCastLocked ? "disabled" : ""
      } title='1 Sin: BLAST 1", FIRE, SCATTER'>1 Sin (1")</button>
          <button type="button" class="seg-btn cbt-bi-tier-btn ${
            activeBiTier === 2 ? "active" : ""
          }" data-cbt-bi-tier="2" ${
        biCastLocked ? "disabled" : ""
      } title='2 Sin: ARMOUR PIERCING, BLAST 2", FIRE, SCATTER'>2 Sin (2" AP)</button>
          <button type="button" class="seg-btn cbt-bi-tier-btn ${
            activeBiTier === 3 ? "active" : ""
          }" data-cbt-bi-tier="3" ${
        biCastLocked ? "disabled" : ""
      } title='3 Sin: ARMOUR PIERCING, BLAST 3", FIRE, SCATTER + IGNORE ARMOUR on direct hit or scatter onto base'>3 Sin (3" AP+IgArm)</button>
        </div>
      `
    : "";

  const attackableCaches = isSupplyRaidMatch(state)
    ? listAttackableSupplyCachesForUnit(state, ruleset, ct.attackerId, action)
    : [];
  const lockedMarkerCheck =
    ct.lockedTargetMarkerId && isSupplyRaidMatch(state)
      ? validateSupplyCacheAttackTarget({
          state,
          ruleset,
          attackerId: ct.attackerId,
          action,
          cacheId: ct.lockedTargetMarkerId,
        })
      : null;

  const targetSelectHtml = action.isCharmOfAcedia
    ? `<div class="rs-micro-hint">Self-buff: makes next Success Roll this Activation an automatic Success.</div>`
    : `
        <div class="cbt-target-row">
          <select id="cbt-target-select" class="field-input compact-select">
            <option value="">🎯 Click Target on Board (or select here)...</option>
            ${allBoardUnits
              .map((u) => {
                const hitAlready =
                  renderMaulState?.mode === "swinging" &&
                  renderAlreadyHitSet.has(u.id);
                return `<option value="${escapeHtml(u.id)}" ${
                  u.id === ct.lockedTargetUnitId ? "selected" : ""
                } ${hitAlready ? "disabled" : ""}>[${escapeHtml(u.code)}] ${escapeHtml(
                  u.name
                )}${hitAlready ? " [Already Hit]" : ""}</option>`;
              })
              .join("")}
            ${attackableCaches
              .map(
                (entry) =>
                  `<option value="marker:${escapeHtml(entry.cache.id)}" ${
                    entry.cache.id === ct.lockedTargetMarkerId ? "selected" : ""
                  }>📦 ${escapeHtml(entry.cache.label)} (${entry.distanceInches.toFixed(
                    1
                  )}")</option>`
              )
              .join("")}
          </select>
          ${
            action.allowGroundPointTarget && !action.isGrenade
              ? `<button type="button" id="cbt-ground-mode-btn" class="mini-btn ${
                  ct.groundTargetMode ? "primary-mini" : ""
                }" title="Target a 1mm visible battlefield ground point">⊕ Ground Pt</button>`
              : ""
          }
        </div>
      `;

  const extraRainingTargetsHtml =
    action.isRainingBlood && action.maxTargetsCount > 1 && ct.lockedTargetUnitId
      ? `
          <div class="cbt-extra-targets">
            <span class="rs-micro-hint">Raining Blood (${action.maxTargetsCount} Targets — click additional enemies on board):</span>
            <div class="chip-wrap">
              ${allBoardUnits
                .filter((u) => u.id !== ct.lockedTargetUnitId)
                .map((u) => {
                  const sel = (ct.lockedExtraTargetIds ?? []).includes(u.id);
                  return `<button type="button" class="mini-chip ${
                    sel ? "active" : ""
                  }" data-cbt-extra-tgt="${escapeHtml(u.id)}">[${escapeHtml(
                    u.code
                  )}]</button>`;
                })
                .join("")}
            </div>
          </div>
        `
      : "";

  // Odds & Modifiers Summary Strip
  let oddsStripHtml = "";
  if (preview) {
    if (!preview.legality.legal) {
      oddsStripHtml = `<div class="cbt-illegal-box">⛔ ${escapeHtml(
        preview.legality.reason ?? "Select a legal target in range & LoS."
      )}</div>`;
    } else if (preview.odds) {
      const o = preview.odds;
      const hasUnspentTough = Boolean(preview.targetDefense?.hasUnspentTough);
      const downSubHtml = hasUnspentTough
        ? `<small>7–8: ${formatOddsPercent(o.regularDownProb)}</small>`
        : "";
      const killBlockHtml = hasUnspentTough
        ? `
              <div class="kill tough-strip-cell">
                <span>KILL (OoA)</span>
                <strong>${formatOddsPercent(o.outOfActionProb)}</strong>
                <small class="strip-tough-readout">🛡 STRIP TOUGH: ${formatOddsPercent(
                  o.stripToughProb
                )}</small>
              </div>
            `
        : `
              <div class="kill"><span>KILL (OoA)</span><strong>${formatOddsPercent(
                o.outOfActionProb
              )}</strong></div>
            `;
      oddsStripHtml = `
          <div class="cbt-odds-bar">
            <div><span>HIT</span><strong>${formatOddsPercent(
              o.action.hitProb
            )}</strong><small>Crit ${formatOddsPercent(
        o.action.critProb
      )}</small></div>
            <div><span>MINOR</span><strong>${formatOddsPercent(
              o.minorHitProb
            )}</strong></div>
            <div><span>DOWN</span><strong>${formatOddsPercent(
              o.downProb
            )}</strong>${downSubHtml}</div>
            ${killBlockHtml}
          </div>
        `;
    }
  }

  const def = preview?.targetDefense;
  const atkOppSide: "south" | "north" =
    attacker.side === "south" ? "north" : "south";
  const atkOpponentIsHuman =
    resolveSideController(state, atkOppSide) === "human";
  const atkBlessMax = atkState.markers.blessing ?? 0;
  const atkIsBloodBlocked = unitBlocksOpponentBloodSpendOnAttack(
    attacker,
    ruleset.catalog,
    {
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      actionMode: action.actionMode,
    }
  );
  const atkPools = getOpponentSpendableSuccessRollPools({
    state,
    profile: attacker,
    uState: atkState,
    catalog: ruleset.catalog,
    isMeleeAttack: action.isMeleeAttack,
    isBloodBlocked: atkIsBloodBlocked,
  });
  const atkBloodMax = atkOpponentIsHuman ? atkPools.bloodMax : 0;
  const atkInfectMax = atkOpponentIsHuman ? atkPools.infectionMax : 0;
  if (!atkOpponentIsHuman) {
    ui.toggles.attackerBloodSpentByOpponent = 0;
    ui.toggles.attackerInfectionSpentByOpponent = 0;
  }
  const tgtState = ct.lockedTargetUnitId
    ? state.units[ct.lockedTargetUnitId]
    : undefined;

  // Compute attacker & defender Sin Donor Chips (for Spells, Black Heart, Blood Magic, Serpent Moon, Oracle Cloak)
  const attackerSinDonors = getEligibleSinDonors(
    state,
    ruleset,
    attacker.side,
    attacker.id
  );
  const attackerMolochFree = hasBrandOfMolochFreeSpell(state, attacker.id);
  const spellBaseSinCost =
    subIdx === 1
      ? action.freeByBrandOfMoloch
        ? 0
        : action.sinCostFixed ?? 0
      : 0;
  const spellMaxSinCost =
    subIdx === 1 &&
    !action.freeByBrandOfMoloch &&
    (action.isBurningInferno || action.isRainingBlood) &&
    !biCastLocked
      ? Math.max(spellBaseSinCost, action.sinCostMax ?? spellBaseSinCost)
      : spellBaseSinCost;
  const activeBlackHeartSin =
    ui.toggles.useBlackHeart && preview?.blackHeartAvailable
      ? attackerMolochFree && !action.freeByBrandOfMoloch
        ? 0
        : 1
      : 0;
  const activeBloodMagicSin =
    subIdx === 1 && ui.toggles.useBloodMagic && preview?.bloodMagicAvailable
      ? attackerMolochFree &&
        !action.freeByBrandOfMoloch &&
        !ui.toggles.useBlackHeart
        ? 0
        : 1
      : 0;
  const totalAttackerSinCost =
    spellBaseSinCost + activeBlackHeartSin + activeBloodMagicSin;
  const maxAttackerSinCost =
    spellMaxSinCost + activeBlackHeartSin + activeBloodMagicSin;
  if (totalAttackerSinCost > 0) {
    if (!ui.attackerSinSeeded) {
      const seeded = seedFrontlineSinQueue(
        attackerSinDonors,
        totalAttackerSinCost
      );
      ui.attackerSinAlloc = seeded.allocation;
      ui.attackerSinQueue = {
        donorOrder: seeded.donorOrder,
        autoFilledCount: seeded.autoFilledCount,
      };
      ui.attackerSinSeeded = true;
    } else {
      const rec = reconcileSinDonorQueue(
        attackerSinDonors,
        totalAttackerSinCost,
        ui.attackerSinAlloc,
        ui.attackerSinQueue.donorOrder,
        ui.attackerSinQueue.autoFilledCount
      );
      ui.attackerSinAlloc = rec.allocation;
      ui.attackerSinQueue = {
        donorOrder: rec.donorOrder,
        autoFilledCount: rec.autoFilledCount,
      };
    }
  } else {
    ui.attackerSinAlloc = {};
    ui.attackerSinQueue = { donorOrder: [], autoFilledCount: 0 };
    ui.attackerSinSeeded = false;
  }

  const attackerSinAllocated = getTotalSinAllocated(
    attackerSinDonors,
    ui.attackerSinAlloc
  );
  const attackerSinPool = attackerSinDonors.reduce(
    (s, d) => s + Math.max(0, Math.round(d.sinCount)),
    0
  );
  const attackerSinReady =
    totalAttackerSinCost === 0 ||
    attackerSinAllocated === totalAttackerSinCost;
  const attackerSinShortfallPrompt = !attackerSinReady
    ? attackerSinPool < totalAttackerSinCost
      ? `Need ${totalAttackerSinCost} Sin (${attackerSinPool} in pool)`
      : spellBaseSinCost === 0 &&
        activeBlackHeartSin === 1 &&
        activeBloodMagicSin === 0
      ? "Select 1 Sin donor or turn off Black Heart"
      : spellBaseSinCost === 0 &&
        activeBloodMagicSin === 1 &&
        activeBlackHeartSin === 0
      ? "Select 1 Sin donor or turn off Blood Magic"
      : `Allocate ${attackerSinAllocated}/${totalAttackerSinCost} Sin or Cancel`
    : null;

  const attackerSinLabels: string[] = [];
  if (spellBaseSinCost > 0 || action.freeByBrandOfMoloch) {
    attackerSinLabels.push(stripTrailingSinCostSuffix(action.shortLabel));
  }
  if (activeBlackHeartSin > 0) attackerSinLabels.push("Black Heart");
  if (activeBloodMagicSin > 0) attackerSinLabels.push("Blood Magic");
  const attackerSinChipsHtml =
    totalAttackerSinCost > 0 || action.freeByBrandOfMoloch
      ? renderSinDonorChipsHtml({
          groupKey: "cbt-atk-sin",
          donors: attackerSinDonors,
          cost: totalAttackerSinCost,
          maxSinCost: maxAttackerSinCost,
          sinCostStep: 1,
          allocation: ui.attackerSinAlloc,
          donorOrder: ui.attackerSinQueue.donorOrder,
          autoFilledCount: ui.attackerSinQueue.autoFilledCount,
          label: attackerSinLabels.join(" + "),
          shortfallPrompt: attackerSinShortfallPrompt,
          compact: true,
          freeByBrandOfMoloch: Boolean(
            action.freeByBrandOfMoloch && totalAttackerSinCost === 0
          ),
        })
      : "";

  const lockedTargetProf = ct.lockedTargetUnitId
    ? store.findUnitProfile(ct.lockedTargetUnitId)
    : undefined;
  const defenderSinDonors = lockedTargetProf
    ? getEligibleSinDonors(
        state,
        ruleset,
        lockedTargetProf.side,
        lockedTargetProf.id
      )
    : [];
  const activeSerpentSin = ui.toggles.serpentMoonSinSpent ?? 0;
  if (activeSerpentSin > 0) {
    if (!ui.defenderSerpentSinSeeded) {
      const seeded = seedFrontlineSinQueue(defenderSinDonors, activeSerpentSin);
      ui.defenderSerpentSinAlloc = seeded.allocation;
      ui.defenderSerpentSinQueue = {
        donorOrder: seeded.donorOrder,
        autoFilledCount: seeded.autoFilledCount,
      };
      ui.defenderSerpentSinSeeded = true;
    } else {
      const rec = reconcileSinDonorQueue(
        defenderSinDonors,
        activeSerpentSin,
        ui.defenderSerpentSinAlloc,
        ui.defenderSerpentSinQueue.donorOrder,
        ui.defenderSerpentSinQueue.autoFilledCount
      );
      ui.defenderSerpentSinAlloc = rec.allocation;
      ui.defenderSerpentSinQueue = {
        donorOrder: rec.donorOrder,
        autoFilledCount: rec.autoFilledCount,
      };
    }
  } else {
    ui.defenderSerpentSinAlloc = {};
    ui.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
    ui.defenderSerpentSinSeeded = false;
  }
  const serpentSinReady =
    activeSerpentSin === 0 ||
    isSinAllocationComplete(
      defenderSinDonors,
      activeSerpentSin,
      ui.defenderSerpentSinAlloc
    );
  const defenderSerpentChipsHtml =
    activeSerpentSin > 0
      ? renderSinDonorChipsHtml({
          groupKey: "cbt-def-serpent",
          donors: defenderSinDonors,
          cost: activeSerpentSin,
          allocation: ui.defenderSerpentSinAlloc,
          donorOrder: ui.defenderSerpentSinQueue.donorOrder,
          autoFilledCount: ui.defenderSerpentSinQueue.autoFilledCount,
          label: "Serpent Moon",
          compact: true,
        })
      : "";

  const oracleCloakActiveNow = Boolean(
    ui.oracleBeastCloakUsed && def?.oracleBeastCloakAvailable
  );
  if (oracleCloakActiveNow) {
    if (!ui.defenderOracleSinSeeded) {
      const seeded = seedFrontlineSinQueue(defenderSinDonors, 3);
      ui.defenderOracleSinAlloc = seeded.allocation;
      ui.defenderOracleSinQueue = {
        donorOrder: seeded.donorOrder,
        autoFilledCount: seeded.autoFilledCount,
      };
      ui.defenderOracleSinSeeded = true;
    } else {
      const rec = reconcileSinDonorQueue(
        defenderSinDonors,
        3,
        ui.defenderOracleSinAlloc,
        ui.defenderOracleSinQueue.donorOrder,
        ui.defenderOracleSinQueue.autoFilledCount
      );
      ui.defenderOracleSinAlloc = rec.allocation;
      ui.defenderOracleSinQueue = {
        donorOrder: rec.donorOrder,
        autoFilledCount: rec.autoFilledCount,
      };
    }
  } else {
    ui.defenderOracleSinAlloc = {};
    ui.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
    ui.defenderOracleSinSeeded = false;
  }
  const oracleSinReady =
    !oracleCloakActiveNow ||
    isSinAllocationComplete(defenderSinDonors, 3, ui.defenderOracleSinAlloc);
  const defenderOracleChipsHtml = oracleCloakActiveNow
    ? renderSinDonorChipsHtml({
        groupKey: "cbt-def-oracle",
        donors: defenderSinDonors,
        cost: 3,
        allocation: ui.defenderOracleSinAlloc,
        donorOrder: ui.defenderOracleSinQueue.donorOrder,
        autoFilledCount: ui.defenderOracleSinQueue.autoFilledCount,
        label: "Oracle Cloak",
        compact: true,
      })
    : "";

  const divingBonusPillHtml = preview?.divingChargeBonusActive
    ? `<div class="cbt-diving-pill">🦅 +1D Diving Charge Armed (Next Melee Attack Only)</div>`
    : "";

  // Marker & Court Reaction Controls (Attacker / Success Roll modifiers separated from Per-Target Injury rows)
  const controlsHtml = action.isCharmOfAcedia
    ? attackerSinChipsHtml
    : `
        ${divingBonusPillHtml}
        <div class="cbt-controls-grid">
          ${
            action.rollKind === "2d6"
              ? `
                <div class="cbt-ctrl-item" title="Spend a friendly Blessing Marker for +1D on this Action roll (max ${atkBlessMax})">
                  <span>✦ Blessing (+1D) <em>/${atkBlessMax}</em></span>
                  ${renderDarkStepperHtml({
                    id: "cbt-atk-bless",
                    min: 0,
                    max: atkBlessMax,
                    value: ui.toggles.attackerBlessingSpent ?? 0,
                    title: "Spend friendly Blessing Markers (+1D each)",
                  })}
                </div>
                ${
                  atkOpponentIsHuman
                    ? `
                      <div class="opp-spend-group" data-opp-spend-group="combat-float" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                        <span class="opp-spend-tag">Opponent:</span>
                        <div class="cbt-ctrl-item" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkBloodMax})">
                          <span>🩸 Blood (-1D) <em>/${atkBloodMax}</em></span>
                          ${renderDarkStepperHtml({
                            id: "cbt-atk-blood",
                            min: 0,
                            max: atkBloodMax,
                            value: ui.toggles.attackerBloodSpentByOpponent ?? 0,
                            title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                          })}
                        </div>
                        ${
                          atkInfectMax > 0
                            ? `
                              <div class="cbt-ctrl-item is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkInfectMax})">
                                <span>☣ Infect (-1D) <em>/${atkInfectMax}</em></span>
                                ${renderDarkStepperHtml({
                                  id: "cbt-atk-infect",
                                  min: 0,
                                  max: atkInfectMax,
                                  value: ui.toggles.attackerInfectionSpentByOpponent ?? 0,
                                  title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                                })}
                              </div>
                            `
                            : ""
                        }
                      </div>
                    `
                    : ""
                }
                <div class="cbt-ctrl-item">
                  <span>Manual ±ActD</span>
                  ${renderDarkStepperHtml({
                    id: "cbt-man-actd",
                    min: -6,
                    max: 6,
                    value: ui.toggles.manualActionDiceMod ?? 0,
                    title: "Manual Action ±DICE",
                  })}
                </div>
              `
              : ""
          }
        </div>
        ${perTargetSectionHtml}

        <div class="chip-wrap cbt-reaction-chips">
          ${
            action.isBowOfLethe
              ? `<button type="button" class="mini-chip active" id="cbt-tog-bow" ${
                  multiShotModeLocked ? "disabled" : ""
                } title="${
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : "Bow of Lethe — Fell Arrows mode toggle"
                }">🏹 Bow of Lethe: ${
                  (ui.toggles.bowOfLetheMode ?? "injury_dice") ===
                  "injury_dice"
                    ? "+2 INJURY DICE"
                    : "IGNORE ARMOUR"
                }</button>`
              : ""
          }
          ${
            action.isTenderiserMaul
              ? `<button type="button" class="mini-chip active" id="cbt-tog-maul" ${
                  maulModeLocked ? "disabled" : ""
                } title="${
                  maulModeLocked
                    ? "Mode locked for this Fight ACTION"
                    : 'Mulch: switch between Crushing Blow (+2 INJURY MODIFIER single target) and Swinging Blow (+1 INJURY MODIFIER vs every enemy within 1")'
                }">🔨 Mulch: ${
                  (renderMaulState?.mode ??
                    ui.toggles.tenderiserMaulMode ??
                    "crushing") === "crushing"
                    ? "Crushing (+2 InjMod)"
                    : "Swinging (+1)"
                }${maulModeLocked ? " 🔒" : ""}</button>`
              : ""
          }
          ${
            action.canExcruciate
              ? `<button type="button" class="mini-chip ${
                  ui.toggles.useExcruciate ? "active" : ""
                }" id="cbt-tog-excruciate" ${
                  multiShotModeLocked ? "disabled" : ""
                } title="${
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : "Excruciate (AUTOMATIC 2, RELOAD)"
                }">⚙ Excruciate (AUTOMATIC 2, RELOAD)${
                  multiShotModeLocked ? " 🔒" : ""
                }</button>`
              : ""
          }
          ${
            action.canPuntGunOvercharge
              ? `<button type="button" class="mini-chip ${
                  ui.toggles.usePuntGunOvercharge ? "active" : ""
                }" id="cbt-tog-overcharge" ${
                  action.puntGunOverchargeEligible === false ||
                  multiShotModeLocked
                    ? "disabled"
                    : ""
                } title="${escapeHtml(
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : action.puntGunOverchargeEligible === false
                    ? action.puntGunOverchargeReason ??
                      "Overcharge requires STRONG or base-to-base contact with a friendly model."
                    : 'Overcharge: gains BLAST 3" and RELOAD, places +1 Blood on attacker and immediately ends Activation'
                )}">💥 Overcharge (BLAST 3", RELOAD)</button>`
              : ""
          }
          ${
            action.canAutocannonFullAuto
              ? `<button type="button" class="mini-chip ${
                  ui.toggles.useAutocannonFullAuto ? "active" : ""
                }" id="cbt-tog-fullauto" ${
                  multiShotModeLocked ? "disabled" : ""
                } title="${
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : "Full Auto: replaces AUTOMATIC 3 with AUTOMATIC 5, adds RISKY and RELOAD"
                }">🔥 Full Auto (AUTO 5, RISKY, RELOAD)${
                  multiShotModeLocked ? " 🔒" : ""
                }</button>`
              : ""
          }
          ${
            preview?.blackHeartAvailable
              ? `<button type="button" class="mini-chip ${
                  ui.toggles.useBlackHeart ? "active" : ""
                }" id="cbt-tog-blackheart">🖤 Black Heart (${
                  attackerMolochFree && !action.freeByBrandOfMoloch
                    ? "FREE"
                    : attackerSinDonors.some((d) => d.markerId === "blood")
                    ? "1 🩸"
                    : "1 Sin"
                } → +1D)</button>`
              : ""
          }
          ${
            preview?.bestialSkinCloakAvailable
              ? `<button type="button" class="mini-chip ${
                  ui.toggles.useBestialSkinCloakHit ? "active" : ""
                }" id="cbt-tog-bestial-hit" title="Spirit of the Beast (Bestial Skin Cloak, 1/Turn): +1 DICE to this Melee Attack Roll">🐺 Bestial Cloak (+1D)</button>`
              : ""
          }
          ${(() => {
            const silverRem =
              preview?.effectiveRollKind === "2d6" && attacker
                ? getSilverDiceRemaining(state, attacker.side, ruleset)
                : 0;
            if (silverRem <= 0) return "";
            return `<button type="button" class="mini-chip cbt-silver-chip ${
              ui.toggles.usePieceOfSilver ? "active is-active" : ""
            }" id="cbt-tog-silver" title="Piece of Silver: substitute 1 rolled D6 with a fixed 6 on Step 1 (${silverRem}/3 remaining)">🪙 Silver 6 (${silverRem}/3)</button>`;
          })()}
          ${
            preview?.bloodMagicAvailable
              ? `<button type="button" class="mini-chip ${
                  ui.toggles.useBloodMagic ? "active" : ""
                }" id="cbt-tog-bloodmagic">🩸 Blood Magic (1 Sin → +1 InjD All)</button>`
              : ""
          }
          ${
            preview?.taediumEligible
              ? `<button type="button" class="mini-chip ${
                  preview.taediumIsOn ? "active" : ""
                }" id="cbt-tog-taedium" ${
                  preview.taediumArmedFromBar ? "disabled" : ""
                } title="${
                  preview.taediumArmedFromBar
                    ? "Taedium Operandi already triggered via Activation Bar for this roll (+0 DICE, RISKY)"
                    : `Taedium Operandi (Silk Bed of Sloth): +0 DICE, places +${preview.taediumSinGain} Sin at Success Roll step and makes this roll RISKY`
                }">⚡ Taedium${
                  preview.taediumArmedFromBar ? " Armed" : ""
                } (+${preview.taediumSinGain} Sin, RISKY)</button>`
              : ""
          }
          ${
            def?.concentratedAttackActive
              ? `<span class="mini-chip active cbt-concentrated-chip" title="Concentrated Attack: Fireteam partner already hit this standing target this joint Activation — Bloodbath costs ${def.bloodbathCost} Blood/Infection (min 2)">🎯 Concentrated Attack (${def.bloodbathCost}🩸 Bloodbath)</span>`
              : ""
          }
          ${
            def && def.serpentMoonMaxSin >= 2
              ? `<button type="button" class="mini-chip ${
                  (ui.toggles.serpentMoonSinSpent ?? 0) > 0 ? "active" : ""
                }" id="cbt-tog-serpent">🌙 Serpent Moon (${
                  ui.toggles.serpentMoonSinSpent ?? 0
                } Sin → -${Math.floor(
                  (ui.toggles.serpentMoonSinSpent ?? 0) / 2
                )} Flat)</button>`
              : ""
          }
          ${
            def?.oracleBeastCloakAvailable
              ? `<button type="button" class="mini-chip ${
                  ui.oracleBeastCloakUsed ? "active" : ""
                }" id="cbt-tog-oracle">🧥 Oracle Cloak (3 Sin → No Effect)</button>`
              : ""
          }
          ${
            action.isIronMaidenFlail
              ? `<button type="button" class="mini-chip ${
                  ui.toggles.ironMaidenCrushedInside ? "active" : ""
                }" id="cbt-tog-ironmaiden">⛓ Crushed Inside (IGNORE ARMOUR, +1 Sin)</button>`
              : ""
          }
          ${
            action.isNaamahriteScourge
              ? `<span class="mini-chip" title="As the Tyrant Made Us: on Hit, opponent chooses IGNORE ARMOUR (Minor Hit → No Effect) or +1 SIN to attacker">⚔ On Hit: Opp Chooses</span>`
              : ""
          }
          ${
            action.isLyingKnife && lockedTargetProf
              ? (() => {
                  const kwOpts = listLyingKnifeCopyableKeywords(
                    ruleset.catalog,
                    lockedTargetProf
                  );
                  if (kwOpts.length === 0) return "";
                  const curKw =
                    ui.toggles.lyingKnifeCopiedKeyword ?? kwOpts[0]!.keyword;
                  return `<select id="cbt-sel-lying-knife" class="mini-select" title="Mercurial Blade: copy 1 Keyword from target's Melee Weapon">${kwOpts
                    .map(
                      (o) =>
                        `<option value="${escapeHtml(o.keyword)}" ${
                          o.keyword === curKw ? "selected" : ""
                        }>🗡 Copy ${escapeHtml(o.keyword)} (${escapeHtml(
                          o.weaponName
                        )})</option>`
                    )
                    .join("")}</select>`;
                })()
              : ""
          }
        </div>
        ${attackerSinChipsHtml}
        ${defenderSerpentChipsHtml}
        ${defenderOracleChipsHtml}

        ${
          preview?.mortalSufferingAvailable ||
          def?.perversionAvailable ||
          action.isTormentorChain ||
          action.parsed.hasScatter
            ? `
              <div class="cbt-special-row">
                ${
                  preview?.mortalSufferingAvailable
                    ? `
                      <div class="cbt-ctrl-item">
                        <span>Mortal Suffering (Blood→Sin)</span>
                        <div class="btn-row">
                          ${renderDarkStepperHtml({
                            id: "cbt-mortal-cnt",
                            min: 0,
                            max: 6,
                            value: ui.mortalSufferingCount,
                          })}
                          <select id="cbt-mortal-rec" class="field-input compact-select">
                            ${preview.mortalSufferingRecipients
                              .map(
                                (r) =>
                                  `<option value="${escapeHtml(r.unitId)}" ${
                                    r.unitId === ui.mortalSufferingRecipientId
                                      ? "selected"
                                      : ""
                                  }>[${escapeHtml(r.code)}]</option>`
                              )
                              .join("")}
                          </select>
                        </div>
                      </div>
                    `
                    : ""
                }
                ${
                  def?.perversionAvailable
                    ? `
                      <div class="cbt-ctrl-item">
                        <span>Opponent Perversion (Strip Sin)</span>
                        ${renderDarkStepperHtml({
                          id: "cbt-perv-cnt",
                          min: 0,
                          max: tgtState?.markers.sin ?? 0,
                          value: ui.perversionStripCount,
                        })}
                      </div>
                    `
                    : ""
                }
                ${
                  action.isTormentorChain
                    ? `
                      <div class="cbt-ctrl-item">
                        <span>Tormentor Pull (0–12")</span>
                        ${renderDarkStepperHtml({
                          id: "cbt-pull-dist",
                          min: 0,
                          max: 12,
                          step: 1,
                          value: ui.tormentorPullInches,
                        })}
                      </div>
                    `
                    : ""
                }
                ${
                  action.parsed.hasScatter
                    ? `
                      <div class="cbt-ctrl-item">
                        <span>Opponent Scatter Bearing (°)</span>
                        ${renderDarkStepperHtml({
                          id: "cbt-scatter-deg",
                          min: 0,
                          max: 359,
                          step: 45,
                          value: ui.scatterAngleDeg,
                          title: "0°=N, 90°=E, 180°=S, 270°=W",
                        })}
                      </div>
                    `
                    : ""
                }
              </div>
            `
            : ""
        }
      `;

  const pendingLedgeHtml =
    ui.showManualDiceInputs && ui.pendingManualLedgeChecks.length > 0
      ? `
          <div class="cbt-illegal-box" style="border-color:#fbbf24;color:#fef3c7;display:flex;flex-direction:column;gap:6px">
            <strong>⚠ Ledge Knockdown Check (Rulebook p. 23 — No Down Penalty)</strong>
            ${ui.pendingManualLedgeChecks
              .map(
                (p) => `
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span><strong>[${escapeHtml(p.code)}]</strong> (−${p.ledge.dropInches.toFixed(
                  1
                )}")</span>
                    <input type="text" data-cbt-ledge-save="${escapeHtml(
                      p.unitId
                    )}" class="field-input compact-input" style="flex:1;min-width:96px" placeholder="Ledge Save D6s (5,3)" value="${escapeHtml(
                  ui.manualLedgeSaveByUnit[p.unitId] ?? ""
                )}" />
                    ${
                      !p.immuneToFallInjury && p.ledge.dropInches >= 3.0 - 1e-4
                        ? `<input type="text" data-cbt-ledge-inj="${escapeHtml(
                            p.unitId
                          )}" class="field-input compact-input" style="flex:1;min-width:96px" placeholder="Fall Inj D6s (4,2)" value="${escapeHtml(
                            ui.manualLedgeFallInjByUnit[p.unitId] ?? ""
                          )}" />`
                        : ""
                    }
                  </div>
                `
              )
              .join("")}
          </div>
        `
      : "";

  const manualDiceBlockHtml = `
      <div class="cbt-manual-toggle-row">
        <button type="button" id="cbt-toggle-manual" class="mini-btn ${
          ui.showManualDiceInputs ? "primary-mini" : ""
        }">
          ⌨ ${ui.showManualDiceInputs ? "Hide Physical Dice" : "Physical Dice"}
        </button>
        ${
          ui.showManualDiceInputs
            ? `
              <input type="text" id="cbt-man-act-csv" class="field-input compact-input" placeholder="Action D6s (e.g. 5,4)" value="${escapeHtml(
                ui.manualActionDiceText
              )}" />
              <input type="text" id="cbt-man-inj-csv" class="field-input compact-input" placeholder="Injury D6s (e.g. 6,3)" value="${escapeHtml(
                ui.manualInjuryDiceText
              )}" />
              ${
                preview?.legality.shootingIntoMelee.applies
                  ? `<input type="text" id="cbt-man-red-csv" class="field-input compact-input cbt-num" placeholder="1D6" value="${escapeHtml(
                      ui.manualRedirectDieText
                    )}" title="Shooting into Melee 1D6 (1-3 Friendly, 4-6 Target)" />`
                  : ""
              }
            `
            : ""
        }
      </div>
      ${pendingLedgeHtml}
    `;

  ctx.onShowingTaediumUnitId(
    !action.isCharmOfAcedia && preview?.taediumEligible ? attacker.id : null
  );

  const allSinReady = attackerSinReady && serpentSinReady && oracleSinReady;
  const canExecute =
    (action.isCharmOfAcedia ||
      Boolean(preview?.legality.legal) ||
      Boolean(lockedMarkerCheck?.ok)) &&
    allSinReady &&
    !biCastLocked;
  const sel = store.getSelection();
  const isAttackerInspected = sel?.kind === "unit" && sel.id === attacker.id;

  const executeCtaText =
    ui.pendingManualLedgeChecks.length > 0
      ? `🎲 Commit + Ledge`
      : action.isCharmOfAcedia
      ? "✦ Cast Charm of Acedia"
      : isAutoSuccessAttack
      ? `✦ Unleash ${escapeHtml(action.shortLabel)}${
          affectedTargetRows.length > 0
            ? ` (${affectedTargetRows.length} Target${
                affectedTargetRows.length === 1 ? "" : "s"
              })`
            : ""
        }`
      : action.rollKind === "no_roll"
      ? `✦ Apply ${escapeHtml(action.shortLabel)}`
      : `🎲 Resolve ${escapeHtml(action.shortLabel)}${
          subTotal > 1 ? ` (${subIdx}/${subTotal})` : ""
        }`;

  if (bottomBarMounted) {
    const targetBarHtml = action.isCharmOfAcedia
      ? `<span class="cbt-bar-status-pill is-info">✦ Next Success Roll Auto-Passes</span>`
      : `
          <select id="cbt-target-select" class="field-input compact-select cbt-bar-target-select" title="Select target (or click directly on the battlefield)">
            <option value="">Click Target on Board…</option>
            ${allBoardUnits
              .map((u) => {
                const hitAlready =
                  renderMaulState?.mode === "swinging" &&
                  renderAlreadyHitSet.has(u.id);
                return `<option value="${escapeHtml(u.id)}" ${
                  u.id === ct.lockedTargetUnitId ? "selected" : ""
                } ${hitAlready ? "disabled" : ""}>[${escapeHtml(u.code)}] ${escapeHtml(
                  u.name
                )}${hitAlready ? " [Already Hit]" : ""}</option>`;
              })
              .join("")}
            ${attackableCaches
              .map(
                (entry) =>
                  `<option value="marker:${escapeHtml(entry.cache.id)}" ${
                    entry.cache.id === ct.lockedTargetMarkerId ? "selected" : ""
                  }>📦 ${escapeHtml(entry.cache.label)} (${entry.distanceInches.toFixed(
                    1
                  )}")</option>`
              )
              .join("")}
          </select>
          ${
            action.allowGroundPointTarget && !action.isGrenade
              ? `<button type="button" id="cbt-ground-mode-btn" class="mini-btn ${
                  ct.groundTargetMode ? "primary-mini" : ""
                }" title="Target a 1mm visible battlefield ground point">⊕ Ground</button>`
              : ""
          }
        `;

    const inlineStatusPillHtml = lockedMarkerCheck
      ? lockedMarkerCheck.ok
        ? `<span class="cbt-bar-status-pill is-info" title="Destroy Supply Cache on Success (7+); no Injury Roll">📦 ${escapeHtml(
            lockedMarkerCheck.cache.label
          )} (${lockedMarkerCheck.distanceInches.toFixed(1)}")</span>`
        : `<span class="cbt-bar-status-pill is-warn" title="${escapeHtml(
            lockedMarkerCheck.reason
          )}">⛔ ${escapeHtml(lockedMarkerCheck.reason)}</span>`
      : preview && !preview.legality.legal
      ? `<span class="cbt-bar-status-pill is-warn" title="${escapeHtml(
          preview.legality.reason ?? "Select a legal target in range & LoS."
        )}">⛔ ${escapeHtml(
          preview.legality.reason ?? "Select legal target"
        )}</span>`
      : action.parsed.hasReload ||
        (action.canExcruciate && ui.toggles.useExcruciate)
      ? `<span class="cbt-bar-status-pill is-caution" title="RELOAD: Ends Activation after attack completes">⚠ RELOAD</span>`
      : "";

    const divingChipHtml = preview?.divingChargeBonusActive
      ? `<span class="cbt-bar-status-pill is-good" title="Diving Charge Passed — +1 DICE armed for next Melee Attack">🦅 +1D</span>`
      : "";

    const secondSwingPenaltyTerm =
      subIdx >= 2
        ? preview?.actionModifiers.find(
            (m) =>
              m.value < 0 &&
              (/off-hand/i.test(m.label) || /champion/i.test(m.label))
          ) ?? null
        : null;
    const secondSwingPenaltyChipHtml = secondSwingPenaltyTerm
      ? `<span class="cbt-bar-status-pill is-warn" data-cbt-second-swing-mod title="${escapeHtml(
          `${secondSwingPenaltyTerm.label} (${secondSwingPenaltyTerm.value} DICE on swing ${subIdx}/${subTotal})`
        )}">${escapeHtml(secondSwingPenaltyTerm.label)} ${
          secondSwingPenaltyTerm.value
        }D</span>`
      : "";

    const inlineBoostChipsHtml = action.isCharmOfAcedia
      ? ""
      : [
          preview?.taediumEligible
            ? `<button type="button" class="mini-chip ${
                preview.taediumIsOn ? "active" : ""
              }" id="cbt-tog-taedium" ${
                preview.taediumArmedFromBar ? "disabled" : ""
              } title="${
                preview.taediumArmedFromBar
                  ? "Taedium Operandi already triggered via Activation Bar for this roll (+0 DICE, RISKY)"
                  : `Taedium Operandi (Silk Bed of Sloth): +0 DICE, places +${preview.taediumSinGain} Sin at Success Roll step and makes this roll RISKY`
              }">⚡ Taedium${
                preview.taediumArmedFromBar ? " Armed" : ""
              } (+${preview.taediumSinGain})</button>`
            : "",
          preview?.blackHeartAvailable
            ? `<button type="button" class="mini-chip ${
                ui.toggles.useBlackHeart ? "active" : ""
              }" id="cbt-tog-blackheart" title="Black Heart (${
                attackerMolochFree && !action.freeByBrandOfMoloch
                  ? "FREE via Brand of Moloch"
                  : attackerSinDonors.some((d) => d.markerId === "blood")
                  ? "1 Blood"
                  : "1 Sin"
              } → +1 DICE)">🖤 Black Heart</button>`
            : "",
          preview?.bestialSkinCloakAvailable
            ? `<button type="button" class="mini-chip ${
                ui.toggles.useBestialSkinCloakHit ? "active" : ""
              }" id="cbt-tog-bestial-hit" title="Spirit of the Beast (Bestial Skin Cloak, 1/Turn): +1 DICE to this Melee Attack Roll">🐺 Bestial Cloak</button>`
            : "",
          (() => {
            const silverRem =
              preview?.effectiveRollKind === "2d6" && attacker
                ? getSilverDiceRemaining(state, attacker.side, ruleset)
                : 0;
            if (silverRem <= 0) return "";
            return `<button type="button" class="mini-chip cbt-silver-chip ${
              ui.toggles.usePieceOfSilver ? "active is-active" : ""
            }" id="cbt-tog-silver" title="Piece of Silver: substitute 1 rolled D6 with a fixed 6 (${silverRem}/3 remaining)">🪙 Silver 6 (${silverRem}/3)</button>`;
          })(),
          action.isTenderiserMaul
            ? `<button type="button" class="mini-chip active" id="cbt-tog-maul" ${
                maulModeLocked ? "disabled" : ""
              } title="${
                maulModeLocked
                  ? "Mode locked for this Fight ACTION"
                  : 'Mulch: Crushing Blow (+2 InjMod) vs Swinging Blow (+1 InjMod, All ≤1")'
              }">🔨 ${
                (renderMaulState?.mode ??
                  ui.toggles.tenderiserMaulMode ??
                  "crushing") === "crushing"
                  ? "Crushing (+2)"
                  : "Swinging (+1)"
              }${maulModeLocked ? " 🔒" : ""}</button>`
            : "",
          action.canExcruciate
            ? `<button type="button" class="mini-chip ${
                ui.toggles.useExcruciate ? "active" : ""
              }" id="cbt-tog-excruciate" ${
                multiShotModeLocked ? "disabled" : ""
              } title="${
                multiShotModeLocked
                  ? "Mode locked for this Shoot ACTION"
                  : "Excruciate: AUTOMATIC 2, RELOAD"
              }">⚙ Excruciate${multiShotModeLocked ? " 🔒" : ""}</button>`
            : "",
          action.canPuntGunOvercharge
            ? `<button type="button" class="mini-chip ${
                ui.toggles.usePuntGunOvercharge ? "active" : ""
              }" id="cbt-tog-overcharge" ${
                action.puntGunOverchargeEligible === false ||
                multiShotModeLocked
                  ? "disabled"
                  : ""
              } title="${escapeHtml(
                multiShotModeLocked
                  ? "Mode locked for this Shoot ACTION"
                  : action.puntGunOverchargeEligible === false
                  ? action.puntGunOverchargeReason ??
                    "Overcharge requires STRONG or base-to-base contact with a friendly model."
                  : 'Overcharge: BLAST 3", RELOAD, +1 Blood & immediate end Activation'
              )}">💥 Overcharge</button>`
            : "",
          action.canAutocannonFullAuto
            ? `<button type="button" class="mini-chip ${
                ui.toggles.useAutocannonFullAuto ? "active" : ""
              }" id="cbt-tog-fullauto" ${
                multiShotModeLocked ? "disabled" : ""
              } title="${
                multiShotModeLocked
                  ? "Mode locked for this Shoot ACTION"
                  : "Full Auto: AUTOMATIC 5, RISKY, RELOAD"
              }">🔥 Full Auto (5)${multiShotModeLocked ? " 🔒" : ""}</button>`
            : "",
          def?.concentratedAttackActive
            ? `<span class="mini-chip active cbt-concentrated-chip" title="Concentrated Attack: Fireteam partner already hit this standing target this joint Activation — Bloodbath costs ${def.bloodbathCost} Blood/Infection (min 2)">🎯 Concentrated Attack (${def.bloodbathCost}🩸 Bloodbath)</span>`
            : "",
          def && def.serpentMoonMaxSin >= 2
            ? `<button type="button" class="mini-chip ${
                (ui.toggles.serpentMoonSinSpent ?? 0) > 0 ? "active" : ""
              }" id="cbt-tog-serpent" title="Blessing of the Serpent Moon">🌙 Serpent (${
                ui.toggles.serpentMoonSinSpent ?? 0
              }S→-${Math.floor(
                (ui.toggles.serpentMoonSinSpent ?? 0) / 2
              )})</button>`
            : "",
          def?.oracleBeastCloakAvailable
            ? `<button type="button" class="mini-chip ${
                ui.oracleBeastCloakUsed ? "active" : ""
              }" id="cbt-tog-oracle" title="Oracle Beast Cloak (3 Sin → No Effect)">🧥 Oracle (3S)</button>`
            : "",
          action.isIronMaidenFlail
            ? `<button type="button" class="mini-chip ${
                ui.toggles.ironMaidenCrushedInside ? "active" : ""
              }" id="cbt-tog-ironmaiden" title="Crushed Inside: IGNORE ARMOUR, +1 Sin">⛓ Crushed Inside</button>`
            : "",
          action.isNaamahriteScourge
            ? `<span class="mini-chip" title="As the Tyrant Made Us: on Hit, opponent chooses IGNORE ARMOUR (Minor Hit → No Effect) or +1 SIN to attacker">⚔ Opp on Hit</span>`
            : "",
          action.isLyingKnife && lockedTargetProf
            ? (() => {
                const kwOpts = listLyingKnifeCopyableKeywords(
                  ruleset.catalog,
                  lockedTargetProf
                );
                if (kwOpts.length === 0) return "";
                const curKw =
                  ui.toggles.lyingKnifeCopiedKeyword ?? kwOpts[0]!.keyword;
                return `<select id="cbt-sel-lying-knife" class="mini-select" title="Mercurial Blade: copy 1 Keyword from target's Melee Weapon">${kwOpts
                  .map(
                    (o) =>
                      `<option value="${escapeHtml(o.keyword)}" ${
                        o.keyword === curKw ? "selected" : ""
                      }>🗡 ${escapeHtml(o.keyword)}</option>`
                  )
                  .join("")}</select>`;
              })()
            : "",
        ]
          .filter(Boolean)
          .join("");

    const atkStepperGroupHtml =
      action.rollKind === "2d6"
        ? `
            <div class="cbt-bar-step-group">
              <div class="cbt-bar-stepper-cell" title="Spend a friendly Blessing Marker for +1D on this Action roll (max ${atkBlessMax})">
                <span class="cbt-bar-lbl">✦ Blessing (+1D) <em>/${atkBlessMax}</em></span>
                ${renderDarkStepperHtml({
                  id: "cbt-atk-bless",
                  min: 0,
                  max: atkBlessMax,
                  value: ui.toggles.attackerBlessingSpent ?? 0,
                  title: "Spend friendly Blessing Markers (+1D each)",
                })}
              </div>
              ${
                atkOpponentIsHuman
                  ? `
                    <div class="opp-spend-group" data-opp-spend-group="combat" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                      <span class="opp-spend-tag">Opponent:</span>
                      <div class="cbt-bar-stepper-cell" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkBloodMax})">
                        <span class="cbt-bar-lbl">🩸 Blood (-1D) <em>/${atkBloodMax}</em></span>
                        ${renderDarkStepperHtml({
                          id: "cbt-atk-blood",
                          min: 0,
                          max: atkBloodMax,
                          value: ui.toggles.attackerBloodSpentByOpponent ?? 0,
                          title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                        })}
                      </div>
                      ${
                        atkInfectMax > 0
                          ? `
                            <div class="cbt-bar-stepper-cell is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkInfectMax})">
                              <span class="cbt-bar-lbl">☣ Infect (-1D) <em>/${atkInfectMax}</em></span>
                              ${renderDarkStepperHtml({
                                id: "cbt-atk-infect",
                                min: 0,
                                max: atkInfectMax,
                                value: ui.toggles.attackerInfectionSpentByOpponent ?? 0,
                                title: "Opposing player only: spend markers on the acting model for -1 DICE each",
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
                  id: "cbt-man-actd",
                  min: -6,
                  max: 6,
                  value: ui.toggles.manualActionDiceMod ?? 0,
                  title: "Manual Action ±DICE",
                })}
              </div>
            </div>
          `
        : "";

    const specialInlineSteppersHtml = [
      preview?.mortalSufferingAvailable
        ? `
            <div class="cbt-bar-stepper-cell" title="Mortal Suffering (Blood → Sin)">
              <span class="cbt-bar-lbl">Mortal Suf</span>
              ${renderDarkStepperHtml({
                id: "cbt-mortal-cnt",
                min: 0,
                max: 6,
                value: ui.mortalSufferingCount,
              })}
              <select id="cbt-mortal-rec" class="field-input compact-select cbt-bar-mini-select">
                ${preview.mortalSufferingRecipients
                  .map(
                    (r) =>
                      `<option value="${escapeHtml(r.unitId)}" ${
                        r.unitId === ui.mortalSufferingRecipientId
                          ? "selected"
                          : ""
                      }>[${escapeHtml(r.code)}]</option>`
                  )
                  .join("")}
              </select>
            </div>
          `
        : "",
      def?.perversionAvailable
        ? `
            <div class="cbt-bar-stepper-cell" title="Opponent Perversion (Strip Sin)">
              <span class="cbt-bar-lbl">Perv <em>/${tgtState?.markers.sin ?? 0}</em></span>
              ${renderDarkStepperHtml({
                id: "cbt-perv-cnt",
                min: 0,
                max: tgtState?.markers.sin ?? 0,
                value: ui.perversionStripCount,
              })}
            </div>
          `
        : "",
      action.isTormentorChain
        ? `
            <div class="cbt-bar-stepper-cell" title="Tormentor Chain Pull (0–12&quot;)">
              <span class="cbt-bar-lbl">Pull"</span>
              ${renderDarkStepperHtml({
                id: "cbt-pull-dist",
                min: 0,
                max: 12,
                step: 1,
                value: ui.tormentorPullInches,
              })}
            </div>
          `
        : "",
    ]
      .filter(Boolean)
      .join("");

    const row2HasAttackerCtrls = Boolean(
      atkStepperGroupHtml || specialInlineSteppersHtml
    );
    const row2Html =
      action.isCharmOfAcedia || !row2HasAttackerCtrls
        ? ""
        : `
            <div class="cbt-bar-row cbt-bar-row-2">
              ${atkStepperGroupHtml}
              ${
                atkStepperGroupHtml && specialInlineSteppersHtml
                  ? `<span class="cbt-bar-vsep" aria-hidden="true"></span>`
                  : ""
              }
              ${
                specialInlineSteppersHtml
                  ? `<div class="cbt-bar-step-group">${specialInlineSteppersHtml}</div>`
                  : ""
              }
            </div>
          `;

    const activeTargetForMods =
      affectedTargetRows.find((r) => r.unitId === ui.activeDeckUnitId) ??
      affectedTargetRows[0] ??
      null;
    const barModRowsHtml =
      preview && preview.legality.legal
        ? renderModifierRowsHtml(
            partitionCombatModifiers(preview, {
              activeTarget: activeTargetForMods,
            }),
            { variant: "bar" }
          )
        : "";
    const modsSubStripHtml = barModRowsHtml
      ? `<div class="cbt-bar-substrip cbt-bar-mods-strip">${barModRowsHtml}</div>`
      : "";

    const perTargetSubStripHtml = perTargetSectionHtml
      ? `<div class="cbt-bar-substrip cbt-bar-targets-strip">${perTargetSectionHtml}</div>`
      : "";

    const sinSubStripContent = [
      attackerSinChipsHtml,
      defenderSerpentChipsHtml,
      defenderOracleChipsHtml,
    ]
      .filter(Boolean)
      .join("");
    const sinSubStripHtml = sinSubStripContent
      ? `<div class="cbt-bar-substrip cbt-bar-sin-strip">${sinSubStripContent}</div>`
      : "";

    const physSubStripHtml = ui.showManualDiceInputs
      ? `
          <div class="cbt-bar-substrip cbt-bar-phys-strip">
            <span class="cbt-bar-lbl">🎲 Physical D6s</span>
            <input type="text" id="cbt-man-act-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Action D6s (e.g. 5,4)" value="${escapeHtml(
              ui.manualActionDiceText
            )}" />
            <input type="text" id="cbt-man-inj-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Injury D6s (e.g. 6,3)" value="${escapeHtml(
              ui.manualInjuryDiceText
            )}" />
            ${
              preview?.legality.shootingIntoMelee.applies
                ? `<input type="text" id="cbt-man-red-csv" class="field-input compact-input cbt-num cbt-bar-red-input" placeholder="1D6" value="${escapeHtml(
                    ui.manualRedirectDieText
                  )}" title="Shooting into Melee 1D6 (1-3 Friendly, 4-6 Target)" />`
                : ""
            }
          </div>
          ${pendingLedgeHtml}
        `
      : "";

    panelEl.innerHTML = `
        <div class="cbt-bar-row cbt-bar-row-1">
          <button
            type="button"
            id="cbt-focus-attacker-btn"
            class="act-code-badge clickable-unit-badge side-${attacker.side} ${
      isAttackerInspected ? "is-inspected" : ""
    }"
            data-no-drag
            title="Click to inspect attacker [${escapeHtml(
              attacker.code
            )}] ${escapeHtml(attacker.name)} in Right Sidebar"
          >⚔ ${escapeHtml(attacker.code)}${
      subTotal > 1 ? ` ${subIdx}/${subTotal}` : ""
    }</button>
          <select id="cbt-action-select" class="field-input compact-select cbt-bar-weapon-select" title="Choose Combat Action / Weapon">
            ${actionOptionsHtml}
          </select>
          ${
            action.sourceLabel
              ? `<span class="cbt-source-pill" data-cbt-action-source="${escapeHtml(
                  action.sourceLabel
                )}" title="Granted by ${escapeHtml(
                  action.sourceLabel
                )}">via ${escapeHtml(action.sourceLabel)}</span>`
              : ""
          }
          ${burningInfernoTierHtml}
          <span class="cbt-bar-arrow" aria-hidden="true">→</span>
          ${targetBarHtml}
          ${inlineStatusPillHtml}
          ${divingChipHtml}
          ${secondSwingPenaltyChipHtml}
          ${
            inlineBoostChipsHtml
              ? `<div class="cbt-inline-chips">${inlineBoostChipsHtml}</div>`
              : ""
          }
          <button type="button" id="cbt-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
            ui.showManualDiceInputs ? "primary-mini" : ""
          }" title="Enter physical tabletop D6 rolls manually">🎲 Physical Dice</button>
          <div class="cbt-bar-row1-right">
            <button type="button" id="cbt-execute-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta" ${
              !canExecute ? "disabled" : ""
            }>${executeCtaText}</button>
            <button type="button" id="cbt-close-btn" class="mini-btn cbt-bar-close-btn" title="Close Combat Panel (Esc)">✕</button>
          </div>
        </div>
        ${extraRainingTargetsHtml}
        ${row2Html}
        ${modsSubStripHtml}
        ${perTargetSubStripHtml}
        ${sinSubStripHtml}
        ${physSubStripHtml}
      `;
  } else {
    panelEl.innerHTML = `
      <div class="cbt-head draggable-handle">
        <div class="cbt-head-title">
          <span class="drag-grip" aria-hidden="true">⠿</span>
          <button
            type="button"
            id="cbt-focus-attacker-btn"
            class="act-code-badge clickable-unit-badge side-${attacker.side} ${
      isAttackerInspected ? "is-inspected" : ""
    }"
            data-no-drag
            title="Click to inspect attacker [${escapeHtml(
              attacker.code
            )}] ${escapeHtml(attacker.name)} in Right Sidebar"
          >⚔ ${escapeHtml(attacker.code)}</button>
          <strong>Tactical Combat${
            subTotal > 1 ? ` — Attack ${subIdx}/${subTotal}` : ""
          }</strong>
        </div>
        <div class="header-drag-actions">
          <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset panel position (or double-click header)">↺</button>
          <button type="button" id="cbt-close-btn" class="mini-btn" title="Close Combat Panel (Esc)">✕</button>
        </div>
      </div>

      <select id="cbt-action-select" class="field-input compact-select">
        ${actionOptionsHtml}
      </select>
      ${burningInfernoTierHtml}

      ${targetSelectHtml}
      ${extraRainingTargetsHtml}
      ${oddsStripHtml}
      ${controlsHtml}
      ${manualDiceBlockHtml}

      <div class="cbt-footer">
        <span class="rs-micro-hint">${
          action.parsed.hasReload ||
          (action.canExcruciate && ui.toggles.useExcruciate)
            ? "⚠ RELOAD: Ends Activation after attack completes"
            : "Ctrl+Z reverts any resolved sub-attack"
        }</span>
        <button type="button" id="cbt-execute-btn" class="action-btn dice-roll-btn compact-btn" ${
          !canExecute ? "disabled" : ""
        }>
          ${executeCtaText}
        </button>
      </div>
    `;
  }

  panelEl.classList.remove("hidden");
  if (!docked) {
    ctx.panelDragClamp();
  }
  bindCombatActionPanelEvents(ctx, ct, action, def?.serpentMoonMaxSin ?? 0, {
    attackerSinDonors,
    spellBaseSinCost,
    activeBlackHeartSin,
    activeBloodMagicSin,
    totalAttackerSinCost,
    maxAttackerSinCost,
    defenderSinDonors,
    activeSerpentSin,
    oracleCloakActive: oracleCloakActiveNow,
  });
  bindMultiTargetScrollCue(panelEl);
  callbacks.onTogglesChanged?.();
}

export function bindCombatActionPanelEvents(
  ctx: CombatActionStripRenderContext,
  ct: CombatTargetingState,
  action: UnitCombatActionOption,
  serpentMoonMaxSin: 0 | 2 | 4 | 6,
  sinCtx: CombatSinRenderContext
): void {
  const {
    panelEl,
    store,
    callbacks,
    ui,
    setActiveDeckUnitId,
    close,
    openSpecialActionsForUnit,
    resetTogglesForNewAction,
    handleResolveAttack,
    rerender,
  } = ctx;

  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-cbt-bi-tier]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTier = Number(btn.dataset.cbtBiTier);
        if (nextTier !== 1 && nextTier !== 2 && nextTier !== 3) return;
        const prevTier = (action.sinCostFixed ?? 1) as 1 | 2 | 3;
        if (nextTier === prevTier) return;
        const nextRequired =
          nextTier + sinCtx.activeBlackHeartSin + sinCtx.activeBloodMagicSin;
        if (nextTier < prevTier) {
          const rec = reconcileSinDonorQueue(
            sinCtx.attackerSinDonors,
            nextRequired,
            ui.attackerSinAlloc,
            ui.attackerSinQueue.donorOrder,
            ui.attackerSinQueue.autoFilledCount
          );
          ui.attackerSinAlloc = rec.allocation;
          ui.attackerSinQueue = {
            donorOrder: rec.donorOrder,
            autoFilledCount: rec.autoFilledCount,
          };
        } else {
          const topped = topUpDeltaSinQueue(
            sinCtx.attackerSinDonors,
            ui.attackerSinAlloc,
            nextTier - prevTier,
            nextRequired,
            ui.attackerSinQueue.donorOrder,
            ui.attackerSinQueue.autoFilledCount
          );
          ui.attackerSinAlloc = topped.allocation;
          ui.attackerSinQueue = {
            donorOrder: topped.donorOrder,
            autoFilledCount: topped.autoFilledCount,
          };
        }
        ui.attackerSinSeeded = true;
        store.patchCombatTargeting({
          actionKey: `spell:up_goetic_burninginferno:${nextTier}`,
          sinCost: nextTier,
        });
      });
    });

  if (sinCtx.totalAttackerSinCost > 0) {
    bindSinDonorChipEvents(panelEl, {
      groupKey: "cbt-atk-sin",
      donors: sinCtx.attackerSinDonors,
      cost: sinCtx.totalAttackerSinCost,
      maxSinCost: sinCtx.maxAttackerSinCost,
      sinCostStep: 1,
      currentAllocation: ui.attackerSinAlloc,
      donorOrder: ui.attackerSinQueue.donorOrder,
      autoFilledCount: ui.attackerSinQueue.autoFilledCount,
      onAutoBumpRequiredCost: (newTotalCost, nextAlloc, nextQueue) => {
        const nextSpellTier = Math.max(
          1,
          Math.min(
            action.sinCostMax ?? 3,
            newTotalCost - sinCtx.activeBlackHeartSin - sinCtx.activeBloodMagicSin
          )
        );
        ui.attackerSinAlloc = nextAlloc;
        if (nextQueue) ui.attackerSinQueue = nextQueue;
        ui.attackerSinSeeded = true;
        if (action.isBurningInferno || action.isRainingBlood) {
          store.patchCombatTargeting({
            actionKey: `spell:${action.sourceId}:${nextSpellTier}`,
            sinCost: nextSpellTier,
          });
        } else {
          rerender();
        }
      },
      onChange: (next, newCost, nextQueue) => {
        ui.attackerSinAlloc = next;
        if (nextQueue) ui.attackerSinQueue = nextQueue;
        if (newCost === undefined || newCost === sinCtx.totalAttackerSinCost) {
          rerender();
        }
      },
    });
  }
  if (sinCtx.activeSerpentSin > 0) {
    bindSinDonorChipEvents(panelEl, {
      groupKey: "cbt-def-serpent",
      donors: sinCtx.defenderSinDonors,
      cost: sinCtx.activeSerpentSin,
      currentAllocation: ui.defenderSerpentSinAlloc,
      donorOrder: ui.defenderSerpentSinQueue.donorOrder,
      autoFilledCount: ui.defenderSerpentSinQueue.autoFilledCount,
      onChange: (next, _newCost, nextQueue) => {
        ui.defenderSerpentSinAlloc = next;
        if (nextQueue) ui.defenderSerpentSinQueue = nextQueue;
        rerender();
      },
    });
  }
  if (sinCtx.oracleCloakActive) {
    bindSinDonorChipEvents(panelEl, {
      groupKey: "cbt-def-oracle",
      donors: sinCtx.defenderSinDonors,
      cost: 3,
      currentAllocation: ui.defenderOracleSinAlloc,
      donorOrder: ui.defenderOracleSinQueue.donorOrder,
      autoFilledCount: ui.defenderOracleSinQueue.autoFilledCount,
      onChange: (next, _newCost, nextQueue) => {
        ui.defenderOracleSinAlloc = next;
        if (nextQueue) ui.defenderOracleSinQueue = nextQueue;
        rerender();
      },
    });
  }

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-close-btn")
    ?.addEventListener("click", () => close());

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-focus-attacker-btn")
    ?.addEventListener("click", () => {
      store.selectEntity(
        { kind: "unit", id: ct.attackerId },
        { forceFocus: true }
      );
    });

  panelEl
    .querySelector<HTMLSelectElement>("#cbt-action-select")
    ?.addEventListener("change", (e) => {
      const nextKey = (e.target as HTMLSelectElement).value;
      if (nextKey.startsWith("special:")) {
        const nextSpecialId = nextKey.slice(
          "special:".length
        ) as UnitSpecialActionKey;
        openSpecialActionsForUnit(ct.attackerId, nextSpecialId);
        return;
      }
      const state = store.getState();
      const ruleset = store.getRuleset();
      const ignoreLocks = state.activeActivation?.unitId !== ct.attackerId;
      const nextAct = filterCombatActionsForMenuGroup(
        extractUnitCombatActions(state, ruleset, ct.attackerId, {
          freeStrikeOnly: ct.actionMode === "free_strike",
          ignoreActivationLocks: ignoreLocks,
        }),
        ct.menuGroup ?? "all"
      ).find((a) => a.actionKey === nextKey);
      if (!nextAct) return;
      resetTogglesForNewAction();
      const defaultGround = shouldDefaultGroundTargetMode(nextAct);
      store.setCombatTargeting({
        attackerId: ct.attackerId,
        actionMode: nextAct.actionMode,
        actionKey: nextAct.actionKey,
        menuGroup: ct.menuGroup,
        isOffHand: nextAct.isOffHand,
        sinCost: nextAct.sinCostFixed,
        groundTargetMode: defaultGround,
        lockedTargetUnitId: defaultGround ? null : ct.lockedTargetUnitId,
        lockedTargetPoint: null,
        lockedExtraTargetIds: [],
        subAttackIndex: 1,
        subAttackTotal: nextAct.subAttackCount,
      });
    });

  panelEl
    .querySelector<HTMLSelectElement>("#cbt-target-select")
    ?.addEventListener("change", (e) => {
      ui.pendingManualLedgeChecks = [];
      const raw = (e.target as HTMLSelectElement).value || null;
      if (raw && raw.startsWith("marker:")) {
        const markerId = raw.slice("marker:".length);
        ui.activeDeckUnitId = null;
        store.patchCombatTargeting({
          lockedTargetUnitId: null,
          lockedTargetPoint: null,
          lockedTargetMarkerId: markerId,
          groundTargetMode: false,
          lockedExtraTargetIds: [],
        });
        callbacks.onFocusRequested?.();
        return;
      }
      const val = raw;
      ui.activeDeckUnitId = val;
      if (val) {
        store.selectEntity({ kind: "unit", id: val }, { forceFocus: true });
      }
      store.patchCombatTargeting({
        lockedTargetUnitId: val,
        lockedTargetPoint: null,
        lockedTargetMarkerId: null,
        groundTargetMode: false,
        lockedExtraTargetIds: [],
      });
      if (val) {
        callbacks.onFocusRequested?.();
      }
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-ground-mode-btn")
    ?.addEventListener("click", () => {
      if (!action.allowGroundPointTarget || action.isGrenade) return;
      const nextGround = !ct.groundTargetMode;
      store.patchCombatTargeting({
        groundTargetMode: nextGround,
        lockedTargetUnitId: nextGround ? null : ct.lockedTargetUnitId,
        lockedTargetPoint: nextGround ? ct.lockedTargetPoint : null,
        lockedTargetMarkerId: nextGround ? null : ct.lockedTargetMarkerId,
      });
    });

  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-cbt-extra-tgt]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = btn.dataset.cbtExtraTgt;
        if (!uid) return;
        store.selectEntity({ kind: "unit", id: uid }, { forceFocus: true });
        const set = new Set(ct.lockedExtraTargetIds ?? []);
        if (set.has(uid)) set.delete(uid);
        else if (1 + set.size < action.maxTargetsCount) set.add(uid);
        store.patchCombatTargeting({ lockedExtraTargetIds: [...set] });
      });
    });

  const bindNum = (sel: string, apply: (val: number) => void): void => {
    const el = panelEl.querySelector<HTMLInputElement>(sel);
    if (!el) return;
    syncStepperArrowStates(el);
    el.addEventListener("input", () => {
      syncStepperArrowStates(el);
    });
    el.addEventListener("change", () => {
      const min = readInputBoundAttr(el, "min");
      const max = readInputBoundAttr(el, "max");
      const parsed = Number.parseInt(el.value, 10);
      const clamped = computeDarkStepperBoundsState(
        Number.isFinite(parsed) ? parsed : 0,
        Number.isFinite(min) ? min : -999,
        Number.isFinite(max) ? max : 999
      ).clampedValue;
      apply(clamped);
      rerender();
    });
  };

  panelEl
    .querySelectorAll<HTMLButtonElement>(".cbt-step-arrow[data-stepper-target]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.dataset.stepperTarget;
        const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
        if (!targetId) return;
        const input = panelEl.querySelector<HTMLInputElement>(`#${targetId}`);
        if (!input || input.disabled) return;
        if (input.dataset.ptUid) {
          ui.activeDeckUnitId = input.dataset.ptUid;
        }
        const min = readInputBoundAttr(input, "min");
        const max = readInputBoundAttr(input, "max");
        const step = readInputBoundAttr(input, "step");
        const cur = Number.parseFloat(input.value);
        const next = stepDarkStepperValue(
          Number.isFinite(cur) ? cur : 0,
          dir,
          Number.isFinite(min) ? min : -999,
          Number.isFinite(max) ? max : 999,
          Number.isFinite(step) && step > 0 ? step : 1
        );
        input.value = String(next);
        syncStepperArrowStates(input);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    });

  bindNum("#cbt-atk-bless", (v) => {
    ui.toggles.attackerBlessingSpent = Math.max(0, v);
  });
  bindNum("#cbt-atk-blood", (v) => {
    const curState = store.getState();
    const curRuleset = store.getRuleset();
    const ctCur = store.getCombatTargeting();
    const atkProf = ctCur ? store.findUnitProfile(ctCur.attackerId) : undefined;
    const atkState = ctCur ? curState.units[ctCur.attackerId] : undefined;
    const isBloodBlocked =
      Boolean(atkProf) &&
      unitBlocksOpponentBloodSpendOnAttack(atkProf!, curRuleset.catalog, {
        isRangedAttack: action.isRangedAttack,
        isMeleeAttack: action.isMeleeAttack,
        actionMode: action.actionMode,
      });
    const maxAtkBlood =
      atkProf && atkState
        ? getOpponentSpendableSuccessRollPools({
            state: curState,
            profile: atkProf,
            uState: atkState,
            catalog: curRuleset.catalog,
            isMeleeAttack: action.isMeleeAttack,
            isBloodBlocked,
          }).bloodMax
        : Math.max(0, v);
    const oppSide = atkProf?.side === "south" ? "north" : "south";
    const oppOver =
      Boolean(atkProf) &&
      sideHasOverindulgence(curState, curRuleset.catalog, oppSide);
    const prevVal = ui.toggles.attackerBloodSpentByOpponent ?? 0;
    if (oppOver && v < prevVal) {
      ui.toggles.attackerBloodSpentByOpponent = 0;
    } else {
      ui.toggles.attackerBloodSpentByOpponent =
        clampOverindulgenceEnemyBloodSpend(v, maxAtkBlood, oppOver);
    }
  });
  bindNum("#cbt-atk-infect", (v) => {
    const curState = store.getState();
    const curRuleset = store.getRuleset();
    const ctCur = store.getCombatTargeting();
    const atkProf = ctCur ? store.findUnitProfile(ctCur.attackerId) : undefined;
    const atkState = ctCur ? curState.units[ctCur.attackerId] : undefined;
    const maxAtkInfect =
      atkProf && atkState
        ? getOpponentSpendableSuccessRollPools({
            state: curState,
            profile: atkProf,
            uState: atkState,
            catalog: curRuleset.catalog,
            isMeleeAttack: action.isMeleeAttack,
          }).infectionMax
        : Math.max(0, v);
    ui.toggles.attackerInfectionSpentByOpponent = Math.max(
      0,
      Math.min(maxAtkInfect, v)
    );
  });
  bindNum("#cbt-man-actd", (v) => {
    ui.toggles.manualActionDiceMod = v;
  });
  bindNum("#cbt-mortal-cnt", (v) => {
    ui.mortalSufferingCount = Math.max(0, v);
  });
  bindNum("#cbt-perv-cnt", (v) => {
    ui.perversionStripCount = Math.max(0, v);
  });
  bindNum("#cbt-pull-dist", (v) => {
    ui.tormentorPullInches = Math.max(0, Math.min(12, v));
  });
  bindNum("#cbt-scatter-deg", (v) => {
    ui.scatterAngleDeg = ((v % 360) + 360) % 360;
  });

  // Bind per-target row hover/click so ANY interaction syncs the stacked XcomHoverCard front card live
  panelEl
    .querySelectorAll<HTMLElement>("[data-cbt-target-row]")
    .forEach((row) => {
      const uid = row.dataset.cbtTargetRow;
      if (!uid) return;
      row.addEventListener("pointerenter", () => {
        setActiveDeckUnitId(uid);
      });
      row.addEventListener("mouseenter", () => {
        setActiveDeckUnitId(uid);
      });
      row.addEventListener("click", () => {
        setActiveDeckUnitId(uid);
      });
    });

  // Bind per-target injury steppers (`Blood /N`, `Bless /N`, `±InjD`, `±Flat`)
  panelEl
    .querySelectorAll<HTMLInputElement>("input[data-pt-uid][data-pt-field]")
    .forEach((el) => {
      const uid = el.dataset.ptUid;
      const field = el.dataset.ptField as
        | "spendTargetBlood"
        | "spendTargetInfection"
        | "spendTargetBlessings"
        | "manualInjuryDiceMod"
        | "manualFlatInjuryMod"
        | undefined;
      if (!uid || !field) return;
      syncStepperArrowStates(el);
      el.addEventListener("focus", () => {
        setActiveDeckUnitId(uid);
      });
      el.addEventListener("input", () => {
        syncStepperArrowStates(el);
        setActiveDeckUnitId(uid);
      });
      el.addEventListener("change", () => {
        const min = readInputBoundAttr(el, "min");
        const max = readInputBoundAttr(el, "max");
        const parsed = Number.parseInt(el.value, 10);
        const clamped = computeDarkStepperBoundsState(
          Number.isFinite(parsed) ? parsed : 0,
          Number.isFinite(min) ? min : -999,
          Number.isFinite(max) ? max : 999
        ).clampedValue;
        const prev = ui.perTargetModifiers[uid] ?? {};
        let nextVal = clamped;
        if (field === "spendTargetBlood") {
          const curState = store.getState();
          const curRuleset = store.getRuleset();
          const ctCur = store.getCombatTargeting();
          const atkProf = ctCur
            ? store.findUnitProfile(ctCur.attackerId)
            : undefined;
          const tgtProf = store.findUnitProfile(uid);
          const atkOver =
            Boolean(atkProf && tgtProf && tgtProf.side !== atkProf.side) &&
            sideHasOverindulgence(
              curState,
              curRuleset.catalog,
              atkProf!.side,
              atkProf
            );
          if (atkOver) {
            const prevBlood = prev.spendTargetBlood ?? 0;
            if (nextVal < prevBlood && !prev.useBloodbath) {
              nextVal = 0;
            } else if (nextVal >= 1 || prev.useBloodbath) {
              nextVal = Number.isFinite(max) ? max : nextVal;
            }
          }
        }
        ui.perTargetModifiers[uid] = {
          ...prev,
          [field]: nextVal,
        };
        ui.activeDeckUnitId = uid;
        rerender();
      });
    });

  // Bind per-target Bloodbath toggles
  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-pt-bloodbath]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = btn.dataset.ptBloodbath;
        if (!uid || btn.disabled) return;
        const prev = ui.perTargetModifiers[uid] ?? {};
        const nextBb = !prev.useBloodbath;
        const nextMod: PerTargetInjuryModifiers = {
          ...prev,
          useBloodbath: nextBb,
        };
        if (nextBb) {
          const curState = store.getState();
          const curRuleset = store.getRuleset();
          const ctCur = store.getCombatTargeting();
          const atkProf = ctCur
            ? store.findUnitProfile(ctCur.attackerId)
            : undefined;
          const tgtProf = store.findUnitProfile(uid);
          const tgtState = curState.units[uid];
          if (
            atkProf &&
            tgtProf &&
            tgtState &&
            tgtProf.side !== atkProf.side &&
            sideHasOverindulgence(
              curState,
              curRuleset.catalog,
              atkProf.side,
              atkProf
            )
          ) {
            const bgDisc = getBlackGrailBloodbathDiscount(
              atkProf,
              curRuleset.catalog
            );
            const bbCost = getBloodbathMarkerCost(
              tgtState.flags.includes("down"),
              bgDisc
            );
            const pool = getTargetInjuryMarkerPool(
              tgtProf,
              tgtState,
              curRuleset.catalog,
              bbCost,
              true
            );
            nextMod.spendTargetBlood = pool.maxExtraBloodDice;
          }
        }
        ui.perTargetModifiers[uid] = nextMod;
        ui.activeDeckUnitId = uid;
        rerender();
      });
    });

  panelEl
    .querySelector<HTMLSelectElement>("#cbt-mortal-rec")
    ?.addEventListener("change", (e) => {
      ui.mortalSufferingRecipientId = (e.target as HTMLSelectElement).value;
    });

  const bindSubIdx = ct.subAttackIndex ?? 1;
  const multiShotModeLocked = bindSubIdx > 1;
  const maulModeLocked =
    bindSubIdx > 1 ||
    (action.isTenderiserMaul &&
      getLockedTenderiserMaulState(store.getState(), ct.attackerId)
        .lockedMode !== null);

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-bow")
    ?.addEventListener("click", () => {
      if (multiShotModeLocked) return;
      ui.toggles.bowOfLetheMode =
        (ui.toggles.bowOfLetheMode ?? "injury_dice") === "injury_dice"
          ? "ignore_armour"
          : "injury_dice";
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-maul")
    ?.addEventListener("click", () => {
      if (maulModeLocked) return;
      ui.toggles.tenderiserMaulMode =
        (ui.toggles.tenderiserMaulMode ?? "crushing") === "crushing"
          ? "swinging"
          : "crushing";
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-excruciate")
    ?.addEventListener("click", () => {
      if (multiShotModeLocked) return;
      ui.toggles.useExcruciate = !ui.toggles.useExcruciate;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-overcharge")
    ?.addEventListener("click", () => {
      if (multiShotModeLocked) return;
      ui.toggles.usePuntGunOvercharge = !ui.toggles.usePuntGunOvercharge;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-fullauto")
    ?.addEventListener("click", () => {
      if (multiShotModeLocked) return;
      ui.toggles.useAutocannonFullAuto = !ui.toggles.useAutocannonFullAuto;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-silver")
    ?.addEventListener("click", () => {
      ui.toggles.usePieceOfSilver = !ui.toggles.usePieceOfSilver;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-bestial-hit")
    ?.addEventListener("click", () => {
      ui.toggles.useBestialSkinCloakHit = !ui.toggles.useBestialSkinCloakHit;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-blackheart")
    ?.addEventListener("click", () => {
      const nextOn = !ui.toggles.useBlackHeart;
      ui.toggles.useBlackHeart = nextOn;
      const nextTotal =
        sinCtx.spellBaseSinCost +
        (nextOn ? 1 : 0) +
        sinCtx.activeBloodMagicSin;
      if (nextOn) {
        if (!ui.attackerSinSeeded) {
          const seeded = seedFrontlineSinQueue(
            sinCtx.attackerSinDonors,
            nextTotal
          );
          ui.attackerSinAlloc = seeded.allocation;
          ui.attackerSinQueue = {
            donorOrder: seeded.donorOrder,
            autoFilledCount: seeded.autoFilledCount,
          };
          ui.attackerSinSeeded = true;
        } else {
          const topped = topUpDeltaSinQueue(
            sinCtx.attackerSinDonors,
            ui.attackerSinAlloc,
            1,
            nextTotal,
            ui.attackerSinQueue.donorOrder,
            ui.attackerSinQueue.autoFilledCount
          );
          ui.attackerSinAlloc = topped.allocation;
          ui.attackerSinQueue = {
            donorOrder: topped.donorOrder,
            autoFilledCount: topped.autoFilledCount,
          };
        }
      } else {
        const rec = reconcileSinDonorQueue(
          sinCtx.attackerSinDonors,
          nextTotal,
          ui.attackerSinAlloc,
          ui.attackerSinQueue.donorOrder,
          ui.attackerSinQueue.autoFilledCount
        );
        ui.attackerSinAlloc = rec.allocation;
        ui.attackerSinQueue = {
          donorOrder: rec.donorOrder,
          autoFilledCount: rec.autoFilledCount,
        };
        if (nextTotal === 0) ui.attackerSinSeeded = false;
      }
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-bloodmagic")
    ?.addEventListener("click", () => {
      const nextOn = !ui.toggles.useBloodMagic;
      ui.toggles.useBloodMagic = nextOn;
      const nextTotal =
        sinCtx.spellBaseSinCost +
        sinCtx.activeBlackHeartSin +
        (nextOn ? 1 : 0);
      if (nextOn) {
        if (!ui.attackerSinSeeded) {
          const seeded = seedFrontlineSinQueue(
            sinCtx.attackerSinDonors,
            nextTotal
          );
          ui.attackerSinAlloc = seeded.allocation;
          ui.attackerSinQueue = {
            donorOrder: seeded.donorOrder,
            autoFilledCount: seeded.autoFilledCount,
          };
          ui.attackerSinSeeded = true;
        } else {
          const topped = topUpDeltaSinQueue(
            sinCtx.attackerSinDonors,
            ui.attackerSinAlloc,
            1,
            nextTotal,
            ui.attackerSinQueue.donorOrder,
            ui.attackerSinQueue.autoFilledCount
          );
          ui.attackerSinAlloc = topped.allocation;
          ui.attackerSinQueue = {
            donorOrder: topped.donorOrder,
            autoFilledCount: topped.autoFilledCount,
          };
        }
      } else {
        const rec = reconcileSinDonorQueue(
          sinCtx.attackerSinDonors,
          nextTotal,
          ui.attackerSinAlloc,
          ui.attackerSinQueue.donorOrder,
          ui.attackerSinQueue.autoFilledCount
        );
        ui.attackerSinAlloc = rec.allocation;
        ui.attackerSinQueue = {
          donorOrder: rec.donorOrder,
          autoFilledCount: rec.autoFilledCount,
        };
        if (nextTotal === 0) ui.attackerSinSeeded = false;
      }
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-taedium")
    ?.addEventListener("click", () => {
      ui.toggles.useTaediumRisky = !ui.toggles.useTaediumRisky;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-serpent")
    ?.addEventListener("click", () => {
      const cur = ui.toggles.serpentMoonSinSpent ?? 0;
      const next = (cur + 2 > serpentMoonMaxSin ? 0 : cur + 2) as
        | 0
        | 2
        | 4
        | 6;
      ui.toggles.serpentMoonSinSpent = next;
      if (next === 0) {
        ui.defenderSerpentSinAlloc = {};
        ui.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
        ui.defenderSerpentSinSeeded = false;
      } else if (!ui.defenderSerpentSinSeeded) {
        const seeded = seedFrontlineSinQueue(sinCtx.defenderSinDonors, next);
        ui.defenderSerpentSinAlloc = seeded.allocation;
        ui.defenderSerpentSinQueue = {
          donorOrder: seeded.donorOrder,
          autoFilledCount: seeded.autoFilledCount,
        };
        ui.defenderSerpentSinSeeded = true;
      } else {
        const topped = topUpDeltaSinQueue(
          sinCtx.defenderSinDonors,
          ui.defenderSerpentSinAlloc,
          Math.max(0, next - cur),
          next,
          ui.defenderSerpentSinQueue.donorOrder,
          ui.defenderSerpentSinQueue.autoFilledCount
        );
        ui.defenderSerpentSinAlloc = topped.allocation;
        ui.defenderSerpentSinQueue = {
          donorOrder: topped.donorOrder,
          autoFilledCount: topped.autoFilledCount,
        };
      }
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-oracle")
    ?.addEventListener("click", () => {
      const nextOn = !ui.oracleBeastCloakUsed;
      ui.oracleBeastCloakUsed = nextOn;
      if (nextOn) {
        const seeded = seedFrontlineSinQueue(sinCtx.defenderSinDonors, 3);
        ui.defenderOracleSinAlloc = seeded.allocation;
        ui.defenderOracleSinQueue = {
          donorOrder: seeded.donorOrder,
          autoFilledCount: seeded.autoFilledCount,
        };
        ui.defenderOracleSinSeeded = true;
      } else {
        ui.defenderOracleSinAlloc = {};
        ui.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
        ui.defenderOracleSinSeeded = false;
      }
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-tog-ironmaiden")
    ?.addEventListener("click", () => {
      ui.toggles.ironMaidenCrushedInside = !ui.toggles.ironMaidenCrushedInside;
      rerender();
    });

  panelEl
    .querySelector<HTMLSelectElement>("#cbt-sel-lying-knife")
    ?.addEventListener("change", (e) => {
      ui.toggles.lyingKnifeCopiedKeyword =
        (e.target as HTMLSelectElement).value || undefined;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-toggle-manual")
    ?.addEventListener("click", () => {
      ui.showManualDiceInputs = !ui.showManualDiceInputs;
      rerender();
    });

  panelEl
    .querySelector<HTMLInputElement>("#cbt-man-act-csv")
    ?.addEventListener("input", (e) => {
      ui.manualActionDiceText = (e.target as HTMLInputElement).value;
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-man-inj-csv")
    ?.addEventListener("input", (e) => {
      ui.manualInjuryDiceText = (e.target as HTMLInputElement).value;
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-man-red-csv")
    ?.addEventListener("input", (e) => {
      ui.manualRedirectDieText = (e.target as HTMLInputElement).value;
    });

  panelEl
    .querySelectorAll<HTMLInputElement>("[data-cbt-ledge-save]")
    .forEach((inp) => {
      inp.addEventListener("input", () => {
        const uid = inp.dataset.cbtLedgeSave;
        if (uid) ui.manualLedgeSaveByUnit[uid] = inp.value;
      });
    });

  panelEl
    .querySelectorAll<HTMLInputElement>("[data-cbt-ledge-inj]")
    .forEach((inp) => {
      inp.addEventListener("input", () => {
        const uid = inp.dataset.cbtLedgeInj;
        if (uid) ui.manualLedgeFallInjByUnit[uid] = inp.value;
      });
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-execute-btn")
    ?.addEventListener("click", () => handleResolveAttack());
}
