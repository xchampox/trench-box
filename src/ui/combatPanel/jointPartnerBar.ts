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
  const otherProf = act.unitId === pA.id ? pB : pA;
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

  const chipHtml = (prof: typeof pA) => {
    const isFocused = act.unitId === prof.id;
    const isEnded =
      endedSet.has(prof.id) || state.units[prof.id]?.flags.includes("activated");
    const st = statusFor(prof.id);
    const chipHighlightTargetId = isFocused ? otherId : prof.id;
    const chipAnchorId = isFocused ? prof.id : act.unitId;
    return `
      <span class="cbt-joint-chip ${isFocused ? "is-focused" : ""} ${
      isEnded ? "is-ended" : ""
    }" data-cbt-joint-unit="${escapeHtml(prof.id)}" data-ft-partner-id="${escapeHtml(
      chipHighlightTargetId
    )}" data-ft-anchor-id="${escapeHtml(chipAnchorId)}" tabindex="0">
        <strong>[${escapeHtml(prof.code)}]</strong> ${escapeHtml(
      prof.name
    )} <em class="cbt-joint-status">${escapeHtml(st)}</em>
      </span>
    `;
  };

  const switchDisabled = pendingLocked || otherEnded || !act.fireteamPartnerId;
  const switchTip = pendingLocked
    ? "Finish the pending reaction before switching partner"
    : otherEnded
    ? `[${otherProf.code}] has already finished its activation`
    : `Switch active control to [${otherProf.code}] (Hotkey: B)`;

  return `
    <div id="cbt-joint-partner-bar" class="cbt-joint-partner-bar">
      <div class="cbt-joint-members">
        ${chipHtml(pA)}
        <span class="cbt-joint-link" aria-hidden="true">🔗</span>
        ${chipHtml(pB)}
        ${ruleBadges.join("")}
      </div>
      <button
        type="button"
        id="cbt-joint-switch-btn"
        class="mini-btn brass-btn cbt-joint-switch-btn"
        data-cbt-switch-to="${escapeHtml(otherId)}"
        data-ft-partner-id="${escapeHtml(otherId)}"
        data-ft-anchor-id="${escapeHtml(act.unitId)}"
        ${switchDisabled ? "disabled" : ""}
        title="${escapeHtml(switchTip)}"
      >
        ⇄ Switch → [${escapeHtml(otherProf.code)}] <kbd>B</kbd>
      </button>
    </div>
  `;
}

/**
 * Prepends `#cbt-joint-partner-bar` into `panelEl` (if a joint activation is open)
 * and wires its 1-click Switch button cleanly.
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

  const switchBtn = panelEl.querySelector<HTMLButtonElement>("#cbt-joint-switch-btn");
  switchBtn?.addEventListener("click", () => {
    ctx.onHoverPartnerUnit?.(null);
    const curState = ctx.store.getState();
    const act = curState.activeActivation;
    const targetId = switchBtn.dataset.cbtSwitchTo;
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
