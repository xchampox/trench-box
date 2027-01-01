import { formatOddsPercent } from "../../engine/diceOdds";
import { isUnitNonBlocking } from "../../engine/geometry";
import type { EngineStore } from "../../engine/state";
import {
  applyMatchAction,
  canCastGoeticSpell,
  evaluateRendTheWorldLine,
  evaluateSinEaterReleasePoint,
  extractUnitSpecialActions,
  findStowedUnitInCarrier,
  getOpponentSpendableSuccessRollPools,
  getPendingSpecialChoice,
  hasBrandOfMolochFreeSpell,
  previewUnitSpecialActionRoll,
  resolveGoeticFuelPool,
  resolveSideController,
  unitHasUnholyTrinket,
  type UnitSpecialActionKey,
  type UnitSpecialActionOption,
} from "../../rulesets/v1_0";
import {
  escapeHtml,
  parseManualDiceCsv,
  readInputBoundAttr,
  renderDarkStepperHtml,
  stepDarkStepperValue,
  type CombatPanelCallbacks,
} from "./types";

export interface SpecialActionsBarState {
  attackerId: string | null;
  selectedId: UnitSpecialActionKey | null;
  targetId: string | null;
  stagedPoint: { x: number; y: number; z?: number } | null;
  sinCount: number;
  blessSpent: number;
  bloodSpent: number;
  infectionSpent: number;
  manualMod: number;
  manualDiceText: string;
  manualInjText: string;
  manualD3Text: string;
  showManual: boolean;
  useUnholyTrinket: boolean;
  useBlackHeart: boolean;
}

export function createSpecialActionsBarState(): SpecialActionsBarState {
  return {
    attackerId: null,
    selectedId: null,
    targetId: null,
    stagedPoint: null,
    sinCount: 1,
    blessSpent: 0,
    bloodSpent: 0,
    infectionSpent: 0,
    manualMod: 0,
    manualDiceText: "",
    manualInjText: "",
    manualD3Text: "",
    showManual: false,
    useUnholyTrinket: false,
    useBlackHeart: false,
  };
}

export function resetSpecialActionsModifiers(
  sp: SpecialActionsBarState
): void {
  sp.stagedPoint = null;
  sp.sinCount = 1;
  sp.blessSpent = 0;
  sp.bloodSpent = 0;
  sp.infectionSpent = 0;
  sp.manualMod = 0;
  sp.manualDiceText = "";
  sp.manualInjText = "";
  sp.manualD3Text = "";
  sp.showManual = false;
  sp.useUnholyTrinket = false;
  sp.useBlackHeart = false;
}

export function clearSpecialActionsSelection(
  sp: SpecialActionsBarState
): void {
  sp.attackerId = null;
  sp.selectedId = null;
  sp.targetId = null;
  sp.stagedPoint = null;
  sp.sinCount = 1;
}

export interface SpecialActionsBarContext {
  panelEl: HTMLDivElement;
  store: EngineStore;
  callbacks: CombatPanelCallbacks;
  sp: SpecialActionsBarState;
  close: () => boolean;
  openSpecialActionsForUnit: (
    attackerId: string,
    preferredActionId?: UnitSpecialActionKey
  ) => boolean;
  rerender: () => void;
  checkHumanDispatchLock: () => { locked: boolean; reason: string | null };
}

export function renderSpecialActionsBar(ctx: SpecialActionsBarContext): void {
  const { panelEl, store, sp, close, openSpecialActionsForUnit, rerender } = ctx;
  const attackerId = sp.attackerId;
  if (!attackerId) {
    panelEl.classList.add("hidden");
    return;
  }
  const state = store.getState();
  const ruleset = store.getRuleset();
  const attacker = store.findUnitProfile(attackerId);
  const atkState = state.units[attackerId];
  if (!attacker || !atkState || isUnitNonBlocking(atkState, ruleset.statusFlags)) {
    sp.attackerId = null;
    panelEl.classList.add("hidden");
    return;
  }

  const options = extractUnitSpecialActions(state, ruleset, attackerId);
  if (options.length === 0) {
    sp.attackerId = null;
    panelEl.classList.add("hidden");
    return;
  }

  const chosen: UnitSpecialActionOption =
    options.find((o) => o.actionId === sp.selectedId) ??
    options.find((o) => o.enabled) ??
    options[0];
  sp.selectedId = chosen.actionId;

  if (chosen.dispatchKind === "combat_torture") {
    openSpecialActionsForUnit(attackerId, "torture");
    return;
  }
  if (chosen.dispatchKind === "combat_trample") {
    openSpecialActionsForUnit(attackerId, "trample");
    return;
  }

  if (
    chosen.targetKind !== "self" &&
    (!sp.targetId || !chosen.legalTargets.some((t) => t.unitId === sp.targetId))
  ) {
    sp.targetId = chosen.legalTargets[0]?.unitId ?? null;
  }
  if (chosen.targetKind === "self") {
    sp.targetId = null;
  }

  const spOppSide: "south" | "north" =
    attacker.side === "south" ? "north" : "south";
  const spOpponentIsHuman =
    resolveSideController(state, spOppSide) === "human";
  const atkBlessMax = atkState.markers.blessing ?? 0;
  const spAtkPools = getOpponentSpendableSuccessRollPools({
    state,
    profile: attacker,
    uState: atkState,
    catalog: ruleset.catalog,
    isMeleeAttack: chosen.actionId === "grind_to_dust",
  });
  const atkBloodMax = spOpponentIsHuman ? spAtkPools.bloodMax : 0;
  const atkInfectMax = spOpponentIsHuman ? spAtkPools.infectionMax : 0;
  sp.blessSpent = Math.max(0, Math.min(atkBlessMax, sp.blessSpent));
  sp.bloodSpent = Math.max(0, Math.min(atkBloodMax, sp.bloodSpent));
  sp.infectionSpent = Math.max(0, Math.min(atkInfectMax, sp.infectionSpent));
  sp.manualMod = Math.max(-6, Math.min(6, sp.manualMod));

  const bhCheck = chosen.requiresRoll
    ? canCastGoeticSpell(state, ruleset, attackerId, "up_goetic_greed_blackheart")
    : { canCast: false, fuelKind: "sin" as const };
  if (!bhCheck.canCast && sp.useBlackHeart) {
    sp.useBlackHeart = false;
  }
  const bhFree = hasBrandOfMolochFreeSpell(state, attackerId);
  const blackHeartChipHtml =
    chosen.requiresRoll && bhCheck.canCast
      ? `<button type="button" id="cbt-sp-blackheart" class="mini-chip ${
          sp.useBlackHeart ? "active" : ""
        }" title="Black Heart (${
          bhFree
            ? "FREE via Brand of Moloch"
            : bhCheck.fuelKind === "blood"
            ? "1 Blood"
            : "1 Sin"
        } → +1 DICE)">🖤 Black Heart (+1D${
          bhFree ? " • FREE" : bhCheck.fuelKind === "blood" ? " • 1 🩸" : " • 1 Sin"
        })</button>`
      : "";

  const preview = previewUnitSpecialActionRoll({
    state,
    ruleset,
    unitId: attackerId,
    option: chosen,
    targetUnitId: sp.targetId,
    attackerBlessingSpent: sp.blessSpent,
    attackerBloodSpentByOpponent: sp.bloodSpent,
    attackerInfectionSpentByOpponent: sp.infectionSpent,
    manualActionDiceMod: sp.manualMod,
  });

  const sel = store.getSelection();
  const isAttackerInspected = sel?.kind === "unit" && sel.id === attacker.id;
  const hasUnholyTrinket =
    chosen.requiresRoll &&
    chosen.isRisky &&
    unitHasUnholyTrinket(attacker, atkState, ruleset.catalog);

  const actionSelectOptionsHtml = options
    .map(
      (opt) =>
        `<option value="${escapeHtml(opt.actionId)}" ${
          opt.actionId === chosen.actionId ? "selected" : ""
        }>${escapeHtml(opt.dropdownLabel)}${
          opt.usedThisActivation
            ? " [Used]"
            : !opt.enabled && opt.lockReason
            ? ` [${escapeHtml(opt.lockReason)}]`
            : ""
        }</option>`
    )
    .join("");

  let specialPointPillHtml = "";
  let rendSinStepperHtml = "";
  if (chosen.actionId === "purge") {
    const stowed = findStowedUnitInCarrier(state, attackerId);
    if (stowed && sp.stagedPoint) {
      const ev = evaluateSinEaterReleasePoint({
        state,
        ruleset,
        carrierId: attackerId,
        victimId: stowed.unitId,
        candidate: sp.stagedPoint,
        allowLedgeFall: true,
      });
      const fallTag =
        ev.dropInches >= ruleset.movement.fallMinDropInches - 1e-4
          ? ` • ⚠ Fall ${ev.dropInches.toFixed(1)}"`
          : "";
      specialPointPillHtml = ev.ok
        ? `<span class="cbt-bar-status-pill is-good">🤮 (${ev.x.toFixed(
            1
          )}", ${ev.y.toFixed(1)}")${escapeHtml(fallTag)}</span>`
        : `<span class="cbt-bar-status-pill is-warn">⛔ ${escapeHtml(
            ev.reason ?? "Invalid Purge point"
          )}</span>`;
    } else if (stowed) {
      specialPointPillHtml = `<span class="cbt-bar-status-pill is-info" title="Click on board within 1.0&quot; of Sin Eater to place [${escapeHtml(
        stowed.profile.code
      )}] (may drop off ledge!), or click Apply for auto-placement">🤮 Click ≤1" on board (or Apply)</span>`;
    }
  } else if (chosen.actionId === "rend_the_world") {
    const fuel = resolveGoeticFuelPool(state, ruleset, attacker.side, attackerId);
    const maxSin = Math.max(1, fuel.totalAvailable);
    sp.sinCount = Math.max(1, Math.min(maxSin, sp.sinCount || 1));
    rendSinStepperHtml = `
      <div class="cbt-bar-stepper-cell" title="Spend N SIN Markers (roll N D6; ≥1 D6 must pair with wielder)">
        <span class="cbt-bar-lbl">😈 Sin D6s <em>/${fuel.totalAvailable}</em></span>
        ${renderDarkStepperHtml({
          id: "cbt-sp-rend-sin",
          min: 1,
          max: maxSin,
          value: sp.sinCount,
          title: "Number of SIN Markers to spend on Rend the World",
        })}
      </div>
    `;
    if (sp.stagedPoint) {
      const ray = evaluateRendTheWorldLine({
        state,
        ruleset,
        actorId: attackerId,
        targetPoint: sp.stagedPoint,
      });
      specialPointPillHtml = ray.ok
        ? `<span class="cbt-bar-status-pill is-good">🔱 (${ray.endPoint.x.toFixed(
            1
          )}", ${ray.endPoint.y.toFixed(1)}") • ${ray.touchedModels.length} model${
            ray.touchedModels.length === 1 ? "" : "s"
          }</span>`
        : `<span class="cbt-bar-status-pill is-warn">⛔ ${escapeHtml(
            ray.reason ?? "Invalid Rend ray"
          )}</span>`;
    } else {
      specialPointPillHtml = `<span class="cbt-bar-status-pill is-info">🔱 Click ≤12" LoS point on board</span>`;
    }
  }

  const targetControlHtml =
    chosen.actionId === "purge" || chosen.actionId === "rend_the_world"
      ? specialPointPillHtml
      : chosen.targetKind === "self"
      ? `<span class="cbt-bar-status-pill is-info" title="${escapeHtml(
          chosen.summary
        )}">✦ Self / Aura</span>`
      : chosen.legalTargets.length === 0
      ? `<span class="cbt-bar-status-pill is-warn" title="${escapeHtml(
          chosen.lockReason ?? "No legal targets in range"
        )}">⛔ No Legal Target</span>`
      : `
          <select id="cbt-sp-target-select" class="field-input compact-select cbt-bar-target-select" title="Select legal target for ${escapeHtml(
            chosen.name
          )}">
            ${chosen.legalTargets
              .map(
                (t) =>
                  `<option value="${escapeHtml(t.unitId)}" ${
                    t.unitId === sp.targetId ? "selected" : ""
                  }>[${escapeHtml(t.code)}] ${escapeHtml(t.name)}${
                    t.isSelf ? " (Self)" : ` (${t.gapInches.toFixed(1)}")`
                  }${t.isDown ? " ↓" : ""}${
                    t.blood > 0 ? ` 🩸${t.blood}` : ""
                  }${
                    chosen.actionId === "price_of_greed"
                      ? ` [Arm ${t.armourFlat}]`
                      : ""
                  }</option>`
              )
              .join("")}
          </select>
        `;

  const treatToggleHtml = "";

  const isLocked =
    !chosen.enabled ||
    Boolean(chosen.lockReason) ||
    (chosen.actionId === "rend_the_world" && !sp.stagedPoint) ||
    (chosen.targetKind !== "self" &&
      chosen.actionId !== "purge" &&
      chosen.actionId !== "rend_the_world" &&
      !sp.targetId);
  const canExecute = !isLocked;

  const oddsPills: string[] = [];
  if (!chosen.enabled || Boolean(chosen.lockReason)) {
    const lockText = chosen.lockReason ?? "Action currently unavailable";
    oddsPills.push(
      `<span class="cbt-bar-status-pill is-warn" data-sp-lock-reason title="${escapeHtml(
        lockText
      )}">⛔ ${escapeHtml(lockText)}</span>`
    );
  } else if (!preview.requiresRoll) {
    oddsPills.push(
      `<span class="cbt-bar-status-pill is-good">✦ Auto (No Roll)</span>`
    );
  } else {
    const modStr =
      preview.effectiveDiceMod > 0
        ? `+${preview.effectiveDiceMod}D`
        : `${preview.effectiveDiceMod}D`;
    oddsPills.push(
      `<span class="cbt-bar-status-pill is-good" title="${escapeHtml(
        preview.modifierBadges.join(" • ") || "Action Success Roll"
      )}">🎲 ${modStr} • Pass ${formatOddsPercent(preview.hitProb)}${
        preview.critProb > 0
          ? ` • Crit ${formatOddsPercent(preview.critProb)}`
          : ""
      }</span>`
    );
    if (preview.riskyEndProb > 0) {
      oddsPills.push(
        `<span class="cbt-bar-status-pill is-caution" title="RISKY Action: failure ends Activation immediately">⚡ Risky End ${formatOddsPercent(
          preview.riskyEndProb
        )}</span>`
      );
    }
    if (preview.priceOfGreedInjury) {
      const pog = preview.priceOfGreedInjury;
      oddsPills.push(
        `<span class="cbt-bar-status-pill is-info" title="Price of Greed vs [${escapeHtml(
          pog.targetCode
        )}]: +${pog.normalBonusDice} InjD (+${pog.critBonusDice} on Crit), Armour ${
          pog.armourFlat
        }">💰 Down ${formatOddsPercent(pog.downProb)} • OoA ${formatOddsPercent(
          pog.outOfActionProb
        )}</span>`
      );
    }
  }

  const executeCtaText = chosen.requiresRoll
    ? `🎲 Resolve ${escapeHtml(chosen.shortLabel)}`
    : `✦ Apply ${escapeHtml(chosen.shortLabel)}`;

  const row2Html = chosen.requiresRoll
    ? `
        <div class="cbt-bar-row cbt-bar-row-2">
          <div class="cbt-bar-step-group">
            <div class="cbt-bar-stepper-cell" title="Spend a friendly Blessing Marker for +1D on this Action roll (max ${atkBlessMax})">
              <span class="cbt-bar-lbl">✦ Blessing (+1D) <em>/${atkBlessMax}</em></span>
              ${renderDarkStepperHtml({
                id: "cbt-sp-bless",
                min: 0,
                max: atkBlessMax,
                value: sp.blessSpent,
                title: "Spend friendly Blessing Markers (+1D each)",
              })}
            </div>
            ${
              spOpponentIsHuman
                ? `
                  <div class="opp-spend-group" data-opp-spend-group="special" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                    <span class="opp-spend-tag">Opponent:</span>
                    <div class="cbt-bar-stepper-cell" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkBloodMax})">
                      <span class="cbt-bar-lbl">🩸 Blood (-1D) <em>/${atkBloodMax}</em></span>
                      ${renderDarkStepperHtml({
                        id: "cbt-sp-blood",
                        min: 0,
                        max: atkBloodMax,
                        value: sp.bloodSpent,
                        title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                      })}
                    </div>
                    ${
                      atkInfectMax > 0
                        ? `
                          <div class="cbt-bar-stepper-cell is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkInfectMax})">
                            <span class="cbt-bar-lbl">☣ Infect (-1D) <em>/${atkInfectMax}</em></span>
                            ${renderDarkStepperHtml({
                              id: "cbt-sp-infect",
                              min: 0,
                              max: atkInfectMax,
                              value: sp.infectionSpent,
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
                id: "cbt-sp-mod",
                min: -6,
                max: 6,
                value: sp.manualMod,
                title: "Manual Action ±DICE",
              })}
            </div>
          </div>
          ${
            hasUnholyTrinket
              ? `<button type="button" id="cbt-sp-trinket" class="mini-chip ${
                  sp.useUnholyTrinket ? "active" : ""
                }" title="Spend Unholy Trinket on Risky failure to keep Activation open">🧿 Unholy Trinket</button>`
              : ""
          }
          <span class="rs-micro-hint">${escapeHtml(chosen.summary)}</span>
        </div>
      `
    : `
        <div class="cbt-bar-row cbt-bar-row-2">
          <span class="rs-micro-hint">${escapeHtml(chosen.summary)}</span>
        </div>
      `;

  const physStripHtml =
    chosen.requiresRoll && sp.showManual
      ? `
          <div class="cbt-bar-substrip cbt-bar-phys-strip">
            <span class="cbt-bar-lbl">🎲 Physical D6s</span>
            <input type="text" id="cbt-sp-man-act" class="field-input compact-input cbt-bar-csv-input" placeholder="Action D6s (e.g. 5,4)" value="${escapeHtml(
              sp.manualDiceText
            )}" />
            ${
              chosen.supportsInjuryRoll
                ? `<input type="text" id="cbt-sp-man-inj" class="field-input compact-input cbt-bar-csv-input" placeholder="Injury D6s (e.g. 6,4)" value="${escapeHtml(
                    sp.manualInjText
                  )}" />`
                : ""
            }
            ${
              chosen.supportsManualD3
                ? `<input type="text" id="cbt-sp-man-d3" class="field-input compact-input cbt-num cbt-bar-red-input" placeholder="D3 (1-3)" value="${escapeHtml(
                    sp.manualD3Text
                  )}" title="Optional physical D3 heal roll (1–3)" />`
                : ""
            }
          </div>
        `
      : "";

  panelEl.innerHTML = `
      <div class="cbt-bar-row cbt-bar-row-1">
        <button
          type="button"
          id="cbt-sp-focus-attacker"
          class="act-code-badge clickable-unit-badge side-${attacker.side} ${
    isAttackerInspected ? "is-inspected" : ""
  }"
          data-no-drag
          title="Click to inspect [${escapeHtml(attacker.code)}] ${escapeHtml(
    attacker.name
  )} in Right Sidebar"
        >★ ${escapeHtml(attacker.code)}</button>
        <select id="cbt-sp-action-select" class="field-input compact-select cbt-bar-weapon-select" title="Choose Special ACTION">
          ${actionSelectOptionsHtml}
        </select>
        ${
          chosen.sourceLabel
            ? `<span class="cbt-source-pill" data-cbt-action-source="${escapeHtml(
                chosen.sourceLabel
              )}" title="Granted by ${escapeHtml(
                chosen.sourceLabel
              )}">via ${escapeHtml(chosen.sourceLabel)}</span>`
            : ""
        }
        <span class="cbt-bar-arrow" aria-hidden="true">→</span>
        ${targetControlHtml}
        ${rendSinStepperHtml}
        ${treatToggleHtml}
        ${blackHeartChipHtml}
        ${oddsPills.join("")}
        ${
          chosen.requiresRoll
            ? `<button type="button" id="cbt-sp-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
                sp.showManual ? "primary-mini" : ""
              }" title="Enter physical tabletop D6 rolls manually">🎲 Physical Dice</button>`
            : ""
        }
        <div class="cbt-bar-row1-right">
          <button type="button" id="cbt-sp-execute-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta${
            !canExecute ? " is-disabled" : ""
          }"${
            !canExecute
              ? ` disabled title="${escapeHtml(
                  chosen.lockReason ?? "Action currently unavailable"
                )}"`
              : ""
          }>${executeCtaText}</button>
          <button type="button" id="cbt-sp-close-btn" class="mini-btn cbt-bar-close-btn" title="Close Actions Bar (Esc)">✕</button>
        </div>
      </div>
      ${row2Html}
      ${physStripHtml}
    `;

  panelEl.classList.remove("hidden");

  // Bind special actions bar events
  panelEl
    .querySelector<HTMLButtonElement>("#cbt-sp-close-btn")
    ?.addEventListener("click", () => close());

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-sp-focus-attacker")
    ?.addEventListener("click", () => {
      store.selectEntity(
        { kind: "unit", id: attackerId },
        { forceFocus: true }
      );
    });

  panelEl
    .querySelector<HTMLSelectElement>("#cbt-sp-action-select")
    ?.addEventListener("change", (e) => {
      const nextId = (e.target as HTMLSelectElement)
        .value as UnitSpecialActionKey;
      openSpecialActionsForUnit(attackerId, nextId);
    });

  panelEl
    .querySelector<HTMLSelectElement>("#cbt-sp-target-select")
    ?.addEventListener("change", (e) => {
      sp.targetId = (e.target as HTMLSelectElement).value || null;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-sp-blackheart")
    ?.addEventListener("click", () => {
      sp.useBlackHeart = !sp.useBlackHeart;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-sp-trinket")
    ?.addEventListener("click", () => {
      sp.useUnholyTrinket = !sp.useUnholyTrinket;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-sp-toggle-manual")
    ?.addEventListener("click", () => {
      sp.showManual = !sp.showManual;
      rerender();
    });

  panelEl
    .querySelector<HTMLInputElement>("#cbt-sp-rend-sin")
    ?.addEventListener("change", (e) => {
      sp.sinCount = Math.max(
        1,
        Number.parseInt((e.target as HTMLInputElement).value, 10) || 1
      );
      rerender();
    });

  panelEl
    .querySelector<HTMLInputElement>("#cbt-sp-bless")
    ?.addEventListener("change", (e) => {
      sp.blessSpent = Math.max(
        0,
        Math.min(
          atkBlessMax,
          Number.parseInt((e.target as HTMLInputElement).value, 10) || 0
        )
      );
      rerender();
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-sp-blood")
    ?.addEventListener("change", (e) => {
      sp.bloodSpent = Math.max(
        0,
        Math.min(
          atkBloodMax,
          Number.parseInt((e.target as HTMLInputElement).value, 10) || 0
        )
      );
      rerender();
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-sp-infect")
    ?.addEventListener("change", (e) => {
      sp.infectionSpent = Math.max(
        0,
        Math.min(
          atkInfectMax,
          Number.parseInt((e.target as HTMLInputElement).value, 10) || 0
        )
      );
      rerender();
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-sp-mod")
    ?.addEventListener("change", (e) => {
      sp.manualMod = Math.max(
        -6,
        Math.min(
          6,
          Number.parseInt((e.target as HTMLInputElement).value, 10) || 0
        )
      );
      rerender();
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
    .querySelector<HTMLInputElement>("#cbt-sp-man-act")
    ?.addEventListener("input", (e) => {
      sp.manualDiceText = (e.target as HTMLInputElement).value;
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-sp-man-inj")
    ?.addEventListener("input", (e) => {
      sp.manualInjText = (e.target as HTMLInputElement).value;
    });
  panelEl
    .querySelector<HTMLInputElement>("#cbt-sp-man-d3")
    ?.addEventListener("input", (e) => {
      sp.manualD3Text = (e.target as HTMLInputElement).value;
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-sp-execute-btn")
    ?.addEventListener("click", () =>
      executeSelectedSpecialAction(ctx, attacker.side, attackerId, chosen)
    );
}

export function executeSelectedSpecialAction(
  ctx: Pick<
    SpecialActionsBarContext,
    | "store"
    | "callbacks"
    | "sp"
    | "rerender"
    | "checkHumanDispatchLock"
  >,
  side: "south" | "north",
  attackerId: string,
  chosen: UnitSpecialActionOption
): void {
  const { store, callbacks, sp, rerender, checkHumanDispatchLock } = ctx;
  if (checkHumanDispatchLock().locked) return;
  callbacks.onBeforeHumanAction?.();
  if (!chosen.enabled || Boolean(chosen.lockReason)) {
    callbacks.onToast(
      `⛔ ${chosen.lockReason ?? "Action currently unavailable."}`,
      "error"
    );
    return;
  }
  const state = store.getState();
  const ruleset = store.getRuleset();

  if (chosen.dispatchKind === "break_vessel") {
    const res = applyMatchAction(
      state,
      { type: "break_vessel", side, unitId: attackerId },
      ruleset
    );
    if (!res.ok) {
      callbacks.onToast(`⛔ ${res.reason}`, "error");
      return;
    }
    store.replaceMatchState(res.state);
    sp.attackerId = null;
    sp.selectedId = null;
    callbacks.onToast(`★ ${res.summary}`, "success");
    callbacks.onActionResolved?.();
    rerender();
    callbacks.onTogglesChanged?.();
    return;
  }

  if (chosen.dispatchKind !== "unit_special_action") return;

  const manualActionDice = sp.showManual
    ? parseManualDiceCsv(sp.manualDiceText)
    : null;
  const manualInjuryDice = sp.showManual
    ? parseManualDiceCsv(sp.manualInjText)
    : null;
  const parsedD3 = sp.showManual
    ? Number.parseInt(sp.manualD3Text.trim(), 10)
    : Number.NaN;
  const manualD3Roll =
    Number.isFinite(parsedD3) && parsedD3 >= 1 && parsedD3 <= 3
      ? parsedD3
      : undefined;

  const res = applyMatchAction(
    state,
    {
      type: "unit_special_action",
      side,
      unitId: attackerId,
      actionId: chosen.actionId as Exclude<
        UnitSpecialActionKey,
        "torture" | "trample" | "break_vessel"
      >,
      ...(chosen.targetKind !== "self" && sp.targetId
        ? { targetUnitId: sp.targetId }
        : {}),
      ...(sp.stagedPoint &&
      (chosen.actionId === "purge" || chosen.actionId === "rend_the_world")
        ? { targetPoint: { ...sp.stagedPoint } }
        : {}),
      ...(chosen.actionId === "rend_the_world"
        ? { sinCount: Math.max(1, sp.sinCount || 1) }
        : {}),
      ...(sp.blessSpent > 0 ? { attackerBlessingSpent: sp.blessSpent } : {}),
      ...(sp.bloodSpent > 0
        ? { attackerBloodSpentByOpponent: sp.bloodSpent }
        : {}),
      attackerInfectionSpentByOpponent: sp.infectionSpent,
      ...(sp.manualMod !== 0 ? { manualActionDiceMod: sp.manualMod } : {}),
      ...(manualActionDice ? { manualActionDice } : {}),
      ...(manualInjuryDice ? { manualInjuryDice } : {}),
      ...(manualD3Roll !== undefined ? { manualD3Roll } : {}),
      ...(sp.useUnholyTrinket ? { useUnholyTrinketOnFail: true } : {}),
      ...(sp.useBlackHeart ? { useBlackHeart: true } : {}),
    },
    ruleset
  );

  if (!res.ok) {
    callbacks.onToast(`⛔ ${res.reason}`, "error");
    return;
  }

  store.replaceMatchState(res.state);
  sp.stagedPoint = null;
  sp.sinCount = 1;
  sp.blessSpent = 0;
  sp.bloodSpent = 0;
  sp.infectionSpent = 0;
  sp.manualMod = 0;
  sp.manualDiceText = "";
  sp.manualInjText = "";
  sp.manualD3Text = "";
  sp.useUnholyTrinket = false;
  sp.useBlackHeart = false;

  const pendingAfter = getPendingSpecialChoice(res.state);
  if (pendingAfter) {
    sp.attackerId = attackerId;
    callbacks.onToast(`★ ${res.summary}`, "info");
    rerender();
    callbacks.onTogglesChanged?.();
    return;
  }

  const remainingEnabled = extractUnitSpecialActions(
    res.state,
    ruleset,
    attackerId
  ).filter((o) => o.enabled);
  if (
    remainingEnabled.length === 0 ||
    res.state.activeActivation?.unitId !== attackerId
  ) {
    sp.attackerId = null;
    sp.selectedId = null;
    sp.targetId = null;
  } else {
    sp.selectedId = remainingEnabled[0].actionId;
    sp.targetId = remainingEnabled[0].legalTargets[0]?.unitId ?? null;
  }

  const prevRollTopId = state.rollLog[0]?.id ?? null;
  const newRollTop = res.state.rollLog[0] ?? null;
  const specialRollFailed = Boolean(
    chosen.requiresRoll &&
      newRollTop &&
      newRollTop.id !== prevRollTopId &&
      newRollTop.mode === "action" &&
      newRollTop.outcome === "FAIL"
  );
  const specialEndedActivation =
    res.state.activeActivation?.unitId !== attackerId;

  if (specialRollFailed) {
    if (specialEndedActivation) {
      callbacks.onToast(`⚠ ${res.summary}`, "error");
    } else {
      callbacks.onToast(`★ ${res.summary}`, "warn");
    }
  } else {
    callbacks.onToast(`★ ${res.summary}`, "success");
  }
  callbacks.onActionResolved?.();
  rerender();
  callbacks.onTogglesChanged?.();
}
