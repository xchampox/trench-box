import type { EngineStore } from "../../engine/state";
import type { MatchState } from "../../engine/types";
import {
  applyMatchAction,
  collectObjectiveGroups,
  getScenarioDescriptor,
  listDeployedElitesForSide,
} from "../../rulesets/v1_0";
import { escapeHtml, type CombatPanelCallbacks } from "./types";

export interface PostDeploySecretBarState {
  postDeploySecretKey: string;
  postDeploySecretSide: "south" | "north" | null;
  postDeployAssetId: string | null;
  postDeployMarkIds: string[];
  postDeployPriorityObjId: string | null;
}

export function createPostDeploySecretBarState(): PostDeploySecretBarState {
  return {
    postDeploySecretKey: "",
    postDeploySecretSide: null,
    postDeployAssetId: null,
    postDeployMarkIds: [],
    postDeployPriorityObjId: null,
  };
}

export function resetPostDeploySecretState(
  secretState: PostDeploySecretBarState,
  store: EngineStore
): void {
  if (secretState.postDeploySecretKey) {
    secretState.postDeploySecretKey = "";
    secretState.postDeploySecretSide = null;
    secretState.postDeployAssetId = null;
    secretState.postDeployMarkIds = [];
    secretState.postDeployPriorityObjId = null;
    store.setHighlightedObjectiveId(null);
  }
}

export function getStagedPostDeploySecretPreview(
  state: MatchState,
  secretState: PostDeploySecretBarState
): {
  side: "south" | "north";
  assetUnitId: string | null;
  markUnitIds: string[];
  priorityObjectiveId: string | null;
} | null {
  if (
    state.scenarioState?.phase !== "post_deploy_secret" ||
    !secretState.postDeploySecretSide ||
    !secretState.postDeploySecretKey
  ) {
    return null;
  }
  return {
    side: secretState.postDeploySecretSide,
    assetUnitId: secretState.postDeployAssetId,
    markUnitIds: [...secretState.postDeployMarkIds],
    priorityObjectiveId: secretState.postDeployPriorityObjId,
  };
}

export function renderPendingPostDeploySecretBar(
  ctx: {
    panelEl: HTMLDivElement;
    store: EngineStore;
    callbacks: CombatPanelCallbacks;
    secretState: PostDeploySecretBarState;
    rerender: () => void;
  },
  state: MatchState,
  side: "south" | "north"
): void {
  const { panelEl, store, callbacks, secretState, rerender } = ctx;
  const ruleset = store.getRuleset();
  const cfg = state.matchConfig;
  if (!cfg) return;
  const oppSide: "south" | "north" = side === "south" ? "north" : "south";
  const sideName = state.rosters[side].name;
  const key = `${cfg.scenarioId}:${cfg.seed}:${side}`;

  if (cfg.scenarioId === "hunt_for_heroes") {
    const friendlyElites = listDeployedElitesForSide(state, ruleset, side);
    const enemyElites = listDeployedElitesForSide(state, ruleset, oppSide);
    const maxMarks = Math.min(3, enemyElites.length);

    if (secretState.postDeploySecretKey !== key) {
      secretState.postDeploySecretKey = key;
      secretState.postDeploySecretSide = side;
      secretState.postDeployAssetId = friendlyElites[0]?.id ?? null;
      // Start with 0 Marks pre-selected so the player deliberately picks 1..min(3, enemyElites)
      // per Rulebook p. 80 without an accidental 1-click lock trap.
      secretState.postDeployMarkIds = [];
      secretState.postDeployPriorityObjId = null;
      store.setHighlightedObjectiveId(null);
    }

    const assetPillsHtml =
      friendlyElites.length === 0
        ? `<span class="cbt-bar-status-pill">No friendly ELITEs deployed (Asset: None)</span>`
        : friendlyElites
            .map((p) => {
              const selected = secretState.postDeployAssetId === p.id;
              return `<button type="button" class="cbt-choice-pill${
                selected ? " is-selected" : ""
              }" role="radio" aria-checked="${
                selected ? "true" : "false"
              }" data-pds-asset="${escapeHtml(p.id)}">${
                selected ? "✓ " : ""
              }[${escapeHtml(p.code)}] ${escapeHtml(p.name)}</button>`;
            })
            .join("");

    const markPillsHtml =
      enemyElites.length === 0
        ? `<span class="cbt-bar-status-pill">No enemy ELITEs deployed (0 Marks)</span>`
        : enemyElites
            .map((p) => {
              const selected = secretState.postDeployMarkIds.includes(p.id);
              return `<button type="button" class="cbt-choice-pill${
                selected ? " is-selected" : ""
              }" role="checkbox" aria-checked="${
                selected ? "true" : "false"
              }" data-pds-mark="${escapeHtml(p.id)}">${
                selected ? "✓ " : ""
              }[${escapeHtml(p.code)}] ${escapeHtml(p.name)}</button>`;
            })
            .join("");

    const validAsset =
      friendlyElites.length === 0
        ? secretState.postDeployAssetId === null
        : Boolean(
            secretState.postDeployAssetId &&
              friendlyElites.some((p) => p.id === secretState.postDeployAssetId)
          );
    const validMarks =
      enemyElites.length === 0
        ? secretState.postDeployMarkIds.length === 0
        : secretState.postDeployMarkIds.length >= 1 &&
          secretState.postDeployMarkIds.length <= maxMarks;
    const canLock = validAsset && validMarks;

    panelEl.classList.remove("hidden");
    panelEl.classList.add("is-bottom-bar");
    panelEl.innerHTML = `
        <div class="cbt-choice-bar post-deploy-secret-bar" data-pending-post-deploy="hunt_for_heroes" data-pds-side="${side}">
          <div class="cbt-choice-context">
            <span class="cbt-step-badge is-hit">🕵 ${escapeHtml(
              sideName
            )} • Secret Marks &amp; Asset</span>
            <span class="cbt-bar-status-pill is-info">Locked choices mask immediately</span>
          </div>
          <div class="pds-groups-col">
            <div class="pds-group-row">
              <span class="pds-group-lbl">Asset (1):</span>
              <div class="cbt-choice-pills" role="radiogroup" aria-label="Friendly Asset">${assetPillsHtml}</div>
            </div>
            <div class="pds-group-row">
              <span class="pds-group-lbl">${
                maxMarks > 0
                  ? `Marks (${secretState.postDeployMarkIds.length}/${maxMarks} — pick 1–${maxMarks}: +2 EoG VP each; all needed for Kill their Leaders):`
                  : "Marks (0/0):"
              }</span>
              <div class="cbt-choice-pills" role="group" aria-label="Enemy Marks">${markPillsHtml}</div>
            </div>
          </div>
          <div class="cbt-choice-apply-zone">
            <button type="button" id="pds-lock-btn" class="action-btn dice-roll-btn compact-btn cbt-resolve-btn cbt-bar-cta" data-pds-lock ${
              canLock ? "" : "disabled"
            }>✓ Lock Intel</button>
          </div>
        </div>
      `;

    panelEl
      .querySelectorAll<HTMLButtonElement>("[data-pds-asset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.pdsAsset ?? null;
          if (!uid) return;
          secretState.postDeployAssetId = uid;
          rerender();
          callbacks.onTogglesChanged?.();
        });
      });

    panelEl
      .querySelectorAll<HTMLButtonElement>("[data-pds-mark]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.pdsMark ?? "";
          if (!uid) return;
          if (secretState.postDeployMarkIds.includes(uid)) {
            secretState.postDeployMarkIds = secretState.postDeployMarkIds.filter(
              (id) => id !== uid
            );
          } else if (secretState.postDeployMarkIds.length < maxMarks) {
            secretState.postDeployMarkIds = [
              ...secretState.postDeployMarkIds,
              uid,
            ];
          }
          rerender();
          callbacks.onTogglesChanged?.();
        });
      });

    panelEl
      .querySelector<HTMLButtonElement>("#pds-lock-btn")
      ?.addEventListener("click", () => {
        const curState = store.getState();
        const desc = getScenarioDescriptor(curState.matchConfig?.scenarioId);
        const res = applyMatchAction(
          curState,
          {
            type: "select_scenario_post_deploy",
            side,
            assetUnitId: secretState.postDeployAssetId,
            markUnitIds: [...secretState.postDeployMarkIds],
          },
          store.getRuleset(),
          desc
        );
        if (!res.ok) {
          callbacks.onToast(res.reason, "error");
          return;
        }
        // Mask immediately before re-render / handoff to next side (Hotseat-safe!)
        secretState.postDeploySecretKey = "";
        secretState.postDeploySecretSide = null;
        secretState.postDeployAssetId = null;
        secretState.postDeployMarkIds = [];
        store.setHighlightedObjectiveId(null);
        store.replaceMatchState(res.state);
        callbacks.onToast(`🔒 ${res.summary}`, "success");
      });
    return;
  }

  if (cfg.scenarioId === "the_high_ground") {
    const objGroups = collectObjectiveGroups(state);
    if (secretState.postDeploySecretKey !== key) {
      secretState.postDeploySecretKey = key;
      secretState.postDeploySecretSide = side;
      secretState.postDeployPriorityObjId = objGroups[0]?.objectiveId ?? null;
      secretState.postDeployAssetId = null;
      secretState.postDeployMarkIds = [];
    }

    const objPillsHtml = objGroups
      .map((g) => {
        const selected = secretState.postDeployPriorityObjId === g.objectiveId;
        return `<button type="button" class="cbt-choice-pill${
          selected ? " is-selected" : ""
        }" role="radio" aria-checked="${
          selected ? "true" : "false"
        }" data-pds-obj="${escapeHtml(g.objectiveId)}">${
          selected ? "✓ " : ""
        }${escapeHtml(g.label)} (${g.maxTopZ.toFixed(1)}")</button>`;
      })
      .join("");

    const canLock = Boolean(
      secretState.postDeployPriorityObjId &&
        objGroups.some(
          (g) => g.objectiveId === secretState.postDeployPriorityObjId
        )
    );

    panelEl.classList.remove("hidden");
    panelEl.classList.add("is-bottom-bar");
    panelEl.innerHTML = `
        <div class="cbt-choice-bar post-deploy-secret-bar" data-pending-post-deploy="the_high_ground" data-pds-side="${side}">
          <div class="cbt-choice-context">
            <span class="cbt-step-badge is-hit">🕵 ${escapeHtml(
              sideName
            )} • Top Priority Objective</span>
            <span class="cbt-bar-status-pill is-info">Hover pill to highlight on map (+3 VP at Game End)</span>
          </div>
          <div class="cbt-choice-pills" role="radiogroup" aria-label="Top Priority Objective">
            ${objPillsHtml}
          </div>
          <div class="cbt-choice-apply-zone">
            <button type="button" id="pds-lock-btn" class="action-btn dice-roll-btn compact-btn cbt-resolve-btn cbt-bar-cta" data-pds-lock ${
              canLock ? "" : "disabled"
            }>✓ Lock Intel</button>
          </div>
        </div>
      `;

    panelEl
      .querySelectorAll<HTMLButtonElement>("[data-pds-obj]")
      .forEach((btn) => {
        const objId = btn.dataset.pdsObj ?? null;
        if (!objId) return;
        btn.addEventListener("pointerenter", () => {
          store.setHighlightedObjectiveId(objId);
        });
        btn.addEventListener("pointerleave", () => {
          // Guard #2: clear transient highlight on pointerleave
          store.setHighlightedObjectiveId(null);
        });
        btn.addEventListener("click", () => {
          secretState.postDeployPriorityObjId = objId;
          store.setHighlightedObjectiveId(objId);
          rerender();
          callbacks.onTogglesChanged?.();
        });
      });

    panelEl
      .querySelector<HTMLButtonElement>("#pds-lock-btn")
      ?.addEventListener("click", () => {
        const curState = store.getState();
        const desc = getScenarioDescriptor(curState.matchConfig?.scenarioId);
        const res = applyMatchAction(
          curState,
          {
            type: "select_scenario_post_deploy",
            side,
            priorityObjectiveId: secretState.postDeployPriorityObjId,
          },
          store.getRuleset(),
          desc
        );
        if (!res.ok) {
          callbacks.onToast(res.reason, "error");
          return;
        }
        // Guard #2 + Hotseat masking: clear transient highlight and selection immediately!
        secretState.postDeploySecretKey = "";
        secretState.postDeploySecretSide = null;
        secretState.postDeployPriorityObjId = null;
        store.setHighlightedObjectiveId(null);
        store.replaceMatchState(res.state);
        callbacks.onToast(`🔒 ${res.summary}`, "success");
      });
  }
}
