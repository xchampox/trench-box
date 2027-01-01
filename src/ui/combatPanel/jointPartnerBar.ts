import { hasPendingInterrupt } from "../../engine/interruptStack";
import type { EngineStore } from "../../engine/state";
import type { MatchState } from "../../engine/types";
import { applyMatchAction } from "../../rulesets/v1_0";
import { escapeHtml } from "./types";

export interface JointPartnerBarContext {
  store: EngineStore;
  onSwitched?: (nextUnitId: string) => void;
  onToast?: (msg: string, tone?: "info" | "success" | "error") => void;
  onHoverPartnerUnit?: (
    partnerUnitId: string | null,
    anchorUnitId?: string | null
  ) => void;
}

/**
 * Renders a compact single-row Joint Activation Partner Bar (`#cbt-joint-partner-bar`)
 * for the top of `CombatPanel` during any active simultaneous joint activation.
 * `M8B.6`: The inactive partner pill itself is the single clickable `<button>` tab
 * (`⇄ [CODE] Name • Ready [B]`), eliminating redundant switch buttons.
 */
export function buildJointPartnerBarHtml(state: MatchState): string {
  const act = state.activeActivation;
  const joint = state.jointActivation;
  if (!act || (!joint && !act.fireteamPartnerId)) return "";

  const pairIds: [string, string] | null = joint
    ? joint.unitIds
    : act.fireteamPartnerId
    ? [act.unitId, act.fireteamPartnerId]
    : null;
  if (!pairIds) return "";

  const findProf = (uid: string) =>
    state.rosters.south.profiles.find((p) => p.id === uid) ??
    state.rosters.north.profiles.find((p) => p.id === uid);

  const pA = findProf(pairIds[0]);
  const pB = findProf(pairIds[1]);
  if (!pA || !pB) return "";

  const endedSet = new Set<string>(joint?.endedUnitIds ?? []);
  const pendingLocked = Boolean(state.pendingReaction || hasPendingInterrupt(state));
  const otherId = act.unitId === pA.id ? pB.id : pA.id;
  const otherU = state.units[otherId];
  const otherEnded =
    endedSet.has(otherId) ||
    !otherU ||
    otherU.flags.includes("activated") ||
    otherU.flags.includes("ooa") ||
    (otherU.flags.includes("down") &&
      act.fireteamPartnerSnapshot &&
      !act.fireteamPartnerSnapshot.beganActivationDown);

  const statusFor = (uid: string): string => {
    if (endedSet.has(uid) || state.units[uid]?.flags.includes("activated")) {
      return "✓ Ended";
    }
    if (act.unitId === uid) {
      const didAct =
        act.shootUsed ||
        act.fightUsed ||
        act.moveUsedInches > 0.05 ||
        act.dashAttempted ||
        act.spellsCastIds.length > 0;
      return didAct ? "Acted" : "Active";
    }
    const snap = act.fireteamPartnerSnapshot;
    if (snap && snap.unitId === uid) {
      const didAct =
        snap.shootUsed ||
        snap.fightUsed ||
        snap.moveUsedInches > 0.05 ||
        snap.dashAttempted ||
        snap.spellsCastIds.length > 0;
      return didAct ? "Acted" : "Ready";
    }
    return "Ready";
  };

  const ruleBadges: string[] = [];
  if (joint?.nonRiskyJointRolls) {
    ruleBadges.push(
      `<span class="cbt-joint-rule-pill is-plutocracy" title="Bank of Mammon Plutocracy: all Risky rolls treated as normal Success Rolls during this simultaneous Activation">🪙 Non-Risky Rolls</span>`
    );
  }
  if (joint?.endPolicy === "independent_carry_on") {
    ruleBadges.push(
      `<span class="cbt-joint-rule-pill is-faithful" title="Faithful Followers: if one partner ends early, the other carries on normally">🙏 Faithful Followers</span>`
    );
  } else {
    const partnerHits =
      joint?.hitsInflictedByUnitId[otherId]?.length ??
      (act.jointHitTargetIds ?? []).filter((k) => k.startsWith(`${otherId}:`)).length;
    if (partnerHits > 0) {
      ruleBadges.push(
        `<span class="cbt-joint-rule-pill is-concentrated" title="Partner already landed a hit this joint Activation — eligible New Antioch models may spend 3 Blood for standing Bloodbath">🎯 Concentrated Attack</span>`
      );
    } else if (joint?.ruleLabel) {
      ruleBadges.push(
        `<span class="cbt-joint-rule-pill">${escapeHtml(joint.ruleLabel)}</span>`
      );
    }
  }

  const switchDisabled = pendingLocked || otherEnded || !act.fireteamPartnerId;

  const chipHtml = (prof: typeof pA) => {
    const isFocused = act.unitId === prof.id;
    const isEnded =
      endedSet.has(prof.id) || state.units[prof.id]?.flags.includes("activated");
    const st = statusFor(prof.id);
    if (isFocused) {
      return `
        <span class="cbt-joint-chip is-focused ${
          isEnded ? "is-ended" : ""
        }" data-cbt-joint-unit="${escapeHtml(prof.id)}" data-ft-partner-id="${escapeHtml(
          otherId
        )}" data-ft-anchor-id="${escapeHtml(prof.id)}" tabindex="0" title="Currently focused joint activation unit">
          <strong>[${escapeHtml(prof.code)}]</strong> ${escapeHtml(
            prof.name
          )} <em class="cbt-joint-status">• ${escapeHtml(st)}</em>
        </span>
      `;
    }
    const switchTip = pendingLocked
      ? "Finish the pending reaction before switching partner"
      : otherEnded
      ? `[${prof.code}] has already finished its activation`
      : `Click to switch active control to [${prof.code}] ${prof.name} (Hotkey: B)`;
    return `
      <button
        type="button"
        class="cbt-joint-chip cbt-joint-tab-btn ${isEnded ? "is-ended" : ""}"
        data-cbt-joint-unit="${escapeHtml(prof.id)}"
        data-cbt-switch-to="${escapeHtml(prof.id)}"
        data-ft-partner-id="${escapeHtml(prof.id)}"
        data-ft-anchor-id="${escapeHtml(act.unitId)}"
        ${switchDisabled ? "disabled" : ""}
        title="${escapeHtml(switchTip)}"
      >
        <span class="cbt-joint-tab-arrow" aria-hidden="true">⇄</span>
        <strong>[${escapeHtml(prof.code)}]</strong> ${escapeHtml(
          prof.name
        )} <em class="cbt-joint-status">• ${escapeHtml(st)}</em>
        <kbd>B</kbd>
      </button>
    `;
  };

  return `
    <div id="cbt-joint-partner-bar" class="cbt-joint-partner-bar">
      <div class="cbt-joint-members">
        ${chipHtml(pA)}
        <span class="cbt-joint-link" aria-hidden="true">🔗</span>
        ${chipHtml(pB)}
        ${ruleBadges.join("")}
      </div>
    </div>
  `;
}

/**
 * Prepends `#cbt-joint-partner-bar` into `panelEl` (if a joint activation is open)
 * and wires its clickable partner tab cleanly.
 */
export function mountJointPartnerBarInPanel(
  panelEl: HTMLElement,
  ctx: JointPartnerBarContext
): void {
  const state = ctx.store.getState();
  const html = buildJointPartnerBarHtml(state);
  if (typeof panelEl.querySelector !== "function") return;
  const existing = panelEl.querySelector("#cbt-joint-partner-bar");
  if (existing) {
    ctx.onHoverPartnerUnit?.(null);
    existing.remove();
  }
  if (!html) return;
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    const barEl = wrap.firstElementChild as HTMLElement | null;
    if (barEl && typeof panelEl.insertBefore === "function") {
      panelEl.insertBefore(barEl, panelEl.firstChild ?? null);
    }
  }

  const barRoot = panelEl.querySelector<HTMLElement>("#cbt-joint-partner-bar");
  if (barRoot && typeof barRoot.querySelectorAll === "function") {
    barRoot
      .querySelectorAll<HTMLElement>("[data-ft-partner-id]")
      .forEach((el) => {
        const partnerId = el.dataset.ftPartnerId ?? null;
        const anchorId = el.dataset.ftAnchorId ?? null;
        if (!partnerId) return;
        const enter = (): void => {
          ctx.onHoverPartnerUnit?.(partnerId, anchorId);
        };
        const leave = (): void => {
          ctx.onHoverPartnerUnit?.(null);
        };
        el.addEventListener("pointerenter", enter);
        el.addEventListener("pointerleave", leave);
        el.addEventListener("focus", enter);
        el.addEventListener("blur", leave);
      });
  }

  const switchTab = panelEl.querySelector<HTMLButtonElement>(
    "button[data-cbt-switch-to]"
  );
  switchTab?.addEventListener("click", () => {
    ctx.onHoverPartnerUnit?.(null);
    const curState = ctx.store.getState();
    const act = curState.activeActivation;
    const targetId = switchTab.dataset.cbtSwitchTo;
    if (!act || !targetId || curState.pendingReaction || hasPendingInterrupt(curState)) return;
    if (curState.matchConfig && curState.scenarioState) {
      const side = curState.activeSide ?? "south";
      const res = applyMatchAction(
        curState,
        { type: "switch_joint_active_unit", side, unitId: targetId },
        ctx.store.getRuleset()
      );
      if (!res.ok) {
        ctx.onToast?.(res.reason, "error");
        return;
      }
      ctx.store.replaceMatchState(res.state);
      ctx.store.clearCombatTargeting();
      ctx.store.selectEntity({ kind: "unit", id: targetId }, { forceFocus: true });
      ctx.onSwitched?.(targetId);
      ctx.onToast?.(res.summary, "info");
    } else if (ctx.store.switchJointActiveUnit(targetId)) {
      ctx.store.clearCombatTargeting();
      ctx.store.selectEntity({ kind: "unit", id: targetId }, { forceFocus: true });
      ctx.onSwitched?.(targetId);
    }
  });
}
