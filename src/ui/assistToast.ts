import { formatSignedInches } from "../engine/canvas";
import {
  clampArmourMod,
  clampInt,
  describeDicePool,
  formatSignedInt,
  getArmourPillValues,
  MAX_DICE_MOD,
  MAX_FLAT_MOD,
  MIN_DICE_MOD,
  MIN_FLAT_MOD,
  rollDicePool,
} from "../engine/dice";
import type { EngineStore } from "../engine/state";
import type {
  ClimbEvent,
  FallEvent,
  RollLogEntry,
  UnitProfile,
} from "../engine/types";
import type { ToastTone } from "./rightSidebar";
import { makeDraggable, type DraggableController } from "./draggable";

export interface CompletedUnitDragAssistInput {
  unitId: string;
  climbEvents: ClimbEvent[];
  fallEvents: FallEvent[];
  shiftBypass: boolean;
  autoSnapZ: boolean;
}

type AssistPromptItem =
  | { kind: "climb"; unitId: string; event: ClimbEvent }
  | { kind: "fall"; unitId: string; event: FallEvent };

export interface AssistToastCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function getOutcomeBadgeClass(outcome: RollLogEntry["outcome"]): string {
  switch (outcome) {
    case "CRITICAL":
      return "outcome-critical";
    case "SUCCESS":
      return "outcome-success";
    case "FAIL":
      return "outcome-fail";
    case "NO_EFFECT":
      return "outcome-no-effect";
    case "MINOR_HIT":
      return "outcome-minor";
    case "DOWN":
      return "outcome-down";
    case "OUT_OF_ACTION":
      return "outcome-ooa";
  }
}

export function unitHasMountaineerKit(profile: UnitProfile): boolean {
  const tokens: string[] = [];
  if (profile.loadout) {
    for (const eq of profile.loadout.equipment) {
      tokens.push(eq.id, eq.name, ...(eq.abilityIds ?? []));
    }
    for (const ab of profile.loadout.abilities) {
      tokens.push(ab.id, ab.name);
    }
    for (const up of profile.loadout.upgrades) {
      tokens.push(up.id, up.name);
    }
  }
  if (profile.equipment) tokens.push(...profile.equipment);
  if (profile.abilities) tokens.push(...profile.abilities);

  for (const raw of tokens) {
    const lower = raw.trim().toLowerCase();
    if (!lower) continue;
    if (
      lower === "eq_mountaineerkit" ||
      lower === "ab_mountaineer" ||
      /mountaineer\s*kit|ropes\s*and\s*pitons/i.test(lower)
    ) {
      return true;
    }
  }
  return false;
}

export class AssistToast {
  private container: HTMLElement;
  private store: EngineStore;
  private callbacks: AssistToastCallbacks;
  private rootEl: HTMLDivElement;
  private dragCtrl: DraggableController;

  private queue: AssistPromptItem[] = [];
  private currentIdx = 0;

  // Transient per-prompt roll controls
  private diceMod = 0;
  private armourMod = 0;
  private flatMod = 0;
  private hasMountaineer = false;
  private lastRoll: RollLogEntry | null = null;

  constructor(
    canvasStageContainer: HTMLElement,
    store: EngineStore,
    callbacks: AssistToastCallbacks
  ) {
    this.container = canvasStageContainer;
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "smart-assist-toast";
    this.rootEl.className = "assist-toast-card hidden";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Smart Movement Assist");
    this.container.appendChild(this.rootEl);

    // Prevent pointer events on the Assist card from starting canvas drags underneath
    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("wheel", (e) => e.stopPropagation());

    this.dragCtrl = makeDraggable(this.rootEl, ".assist-head", {
      boundsEl: this.container,
      paddingPx: 10,
    });

    this.store.subscribe(() => {
      if (!this.isOpen()) return;
      if (!this.store.getAssistEnabled()) {
        this.dismiss();
        return;
      }
      const active = this.queue[this.currentIdx];
      if (!active) {
        this.dismiss();
        return;
      }
      const state = this.store.getState();
      if (!state.units[active.unitId] || !this.store.findUnitProfile(active.unitId)) {
        this.dismiss();
      }
    });
  }

  isOpen(): boolean {
    return !this.rootEl.classList.contains("hidden") && this.queue.length > 0;
  }

  dismiss(): void {
    this.queue = [];
    this.currentIdx = 0;
    this.lastRoll = null;
    this.rootEl.classList.add("hidden");
    this.rootEl.innerHTML = "";
  }

  presentFromDrag(input: CompletedUnitDragAssistInput): void {
    if (!this.store.getAssistEnabled() || !input.autoSnapZ || input.shiftBypass) {
      return;
    }

    const items: AssistPromptItem[] = [];
    for (const ev of input.climbEvents) {
      items.push({ kind: "climb", unitId: input.unitId, event: ev });
    }
    for (const ev of input.fallEvents) {
      items.push({ kind: "fall", unitId: input.unitId, event: ev });
    }

    if (items.length === 0) {
      return;
    }

    this.queue = items;
    this.currentIdx = 0;
    this.initPromptState();
    this.rootEl.classList.remove("hidden");
    this.render();
  }

  private advanceOrDismiss(): void {
    if (this.currentIdx + 1 < this.queue.length) {
      this.currentIdx += 1;
      this.initPromptState();
      this.render();
    } else {
      this.dismiss();
    }
  }

  private initPromptState(): void {
    this.lastRoll = null;
    const item = this.queue[this.currentIdx];
    if (!item) return;

    const profile = this.store.findUnitProfile(item.unitId);
    const rulesetDice = this.store.getRuleset().dice;

    if (item.kind === "climb") {
      this.hasMountaineer = profile ? unitHasMountaineerKit(profile) : false;
      this.diceMod = this.hasMountaineer ? 1 : 0;
      this.armourMod = 0;
      this.flatMod = 0;
    } else {
      this.hasMountaineer = false;
      this.diceMod = clampInt(
        item.event.bonusInjuryDice,
        MIN_DICE_MOD,
        MAX_DICE_MOD
      );
      const rawArmour = profile?.stats?.armour ?? profile?.armour ?? 0;
      this.armourMod = clampArmourMod(rawArmour, rulesetDice);
      this.flatMod = 0;
    }
  }

  private renderRollResultHtml(roll: RollLogEntry): string {
    const outcomeClass = getOutcomeBadgeClass(roll.outcome);
    const diceTiles = roll.allDice
      .map((d) => {
        if (d.kept) {
          const six = d.value === 6 ? " die-six" : "";
          return `<div class="die-tile assist-die kept${six}" title="Kept d6: ${d.value}"><span>${d.value}</span></div>`;
        }
        return `<div class="die-tile assist-die dropped" title="Dropped d6: ${d.value}"><span>${d.value}</span></div>`;
      })
      .join("");

    const keptFaces = roll.allDice.filter((d) => d.kept).map((d) => d.value);
    const mathParts = [`(${keptFaces.join(" + ")}) = ${roll.keptSum}`];
    if (roll.mode !== "action" && roll.armourMod !== 0) {
      mathParts.push(`Arm ${formatSignedInt(roll.armourMod)}`);
    }
    if (roll.flatMod !== 0) {
      mathParts.push(`Flat ${formatSignedInt(roll.flatMod)}`);
    }

    return `
      <div class="assist-roll-box">
        <div class="assist-roll-top">
          <div class="dice-tiles-row">${diceTiles}</div>
          <span class="outcome-badge ${outcomeClass}">${escapeHtml(
      roll.outcomeLabel
    )}</span>
        </div>
        <div class="assist-roll-math">
          <span>${escapeHtml(mathParts.join(" · "))}</span>
          <span>Total <strong>${roll.total}</strong></span>
        </div>
      </div>
    `;
  }

  private render(): void {
    const item = this.queue[this.currentIdx];
    if (!item) {
      this.dismiss();
      return;
    }

    const profile = this.store.findUnitProfile(item.unitId);
    const uState = this.store.getState().units[item.unitId];
    if (!profile || !uState) {
      this.dismiss();
      return;
    }

    const ruleset = this.store.getRuleset();
    const stepBadge =
      this.queue.length > 1
        ? `<span class="assist-step-pill">${this.currentIdx + 1}/${
            this.queue.length
          }</span>`
        : "";
    const unitTitle = `[${profile.code}] ${profile.name}`;

    if (item.kind === "climb") {
      const ev = item.event;
      const poolDesc = describeDicePool("action", this.diceMod);
      const mountaineerHtml = this.hasMountaineer
        ? `<div class="assist-hint-badge" title="Loadout includes Mountaineer Kit / Ropes and Pitons (+1 DICE pre-applied)">⛏ Mountaineer Kit equipped (+1D)</div>`
        : "";

      const rollHtml = this.lastRoll
        ? this.renderRollResultHtml(this.lastRoll)
        : "";

      const failActionHtml =
        this.lastRoll?.outcome === "FAIL"
          ? `
            <button type="button" id="ast-climb-park" class="action-btn danger-btn compact-btn full-width">
              ↩ Park at Wall Base (z${formatSignedInches(
                ev.lowerZ
              )}) &amp; Mark Activated
            </button>
          `
          : "";

      const dismissLabel =
        this.currentIdx + 1 < this.queue.length
          ? "Next Prompt →"
          : this.lastRoll
          ? "Keep on Roof"
          : "Auto-Pass (Effect)";

      this.rootEl.innerHTML = `
        <div class="assist-head draggable-handle">
          <div class="assist-title-wrap">
            <span class="drag-grip" aria-hidden="true">⠿</span>
            <span class="assist-kicker">🧗 Sheer Climb (+${ev.climbHeight.toFixed(
              1
            )}")</span>
            ${stepBadge}
          </div>
          <div class="header-drag-actions">
            <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset position (or double-click header)">↺</button>
            <button type="button" id="ast-close" class="mini-btn" title="Dismiss (Esc)">✕</button>
          </div>
        </div>

        <div class="assist-unit-line" title="${escapeHtml(unitTitle)}">
          <strong>${escapeHtml(unitTitle)}</strong>
          <span class="assist-sub">→ ${escapeHtml(
            ev.terrainLabel
          )} (${formatSignedInches(ev.upperZ)})</span>
        </div>

        ${mountaineerHtml}

        <div class="assist-mod-row">
          <span class="assist-mod-lbl" title="${escapeHtml(
            poolDesc.summaryText
          )}">Action 2D6 (${ruleset.dice.successTarget}+)</span>
          <div class="stepper-inline">
            <button type="button" id="ast-dice-dec" class="step-btn" ${
              this.diceMod <= MIN_DICE_MOD ? "disabled" : ""
            }>−</button>
            <strong class="dice-mod-readout ${
              this.diceMod > 0 ? "mod-pos" : this.diceMod < 0 ? "mod-neg" : ""
            }">${formatSignedInt(this.diceMod)} DICE</strong>
            <button type="button" id="ast-dice-inc" class="step-btn" ${
              this.diceMod >= MAX_DICE_MOD ? "disabled" : ""
            }>+</button>
          </div>
        </div>

        ${rollHtml}
        ${failActionHtml}

        <div class="assist-actions">
          <button type="button" id="ast-roll-climb" class="action-btn dice-roll-btn compact-btn">
            🎲 Roll Climb (${poolDesc.poolSize}D6)
          </button>
          <button type="button" id="ast-auto-pass" class="action-btn secondary-btn compact-btn">
            ${dismissLabel}
          </button>
        </div>
      `;

      this.bindCommonControls();

      this.rootEl
        .querySelector<HTMLButtonElement>("#ast-roll-climb")!
        .addEventListener("click", () => {
          const entry = rollDicePool({
            rulesetDice: ruleset.dice,
            mode: "action",
            diceMod: this.diceMod,
            turn: this.store.getState().turn,
            actorLabel: `[${profile.code}] ${profile.name} (Climb +${ev.climbHeight}")`,
          });
          this.store.recordRoll(entry);
          this.lastRoll = entry;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#ast-auto-pass")!
        .addEventListener("click", () => this.advanceOrDismiss());

      const parkBtn =
        this.rootEl.querySelector<HTMLButtonElement>("#ast-climb-park");
      parkBtn?.addEventListener("click", () => {
        this.store.relocateUnitWithFlags(
          profile.id,
          {
            x: ev.wallBasePoint.x,
            y: ev.wallBasePoint.y,
            z: ev.lowerZ,
          },
          ["activated"]
        );
        this.callbacks.onToast(
          `Parked [${profile.code}] at wall base (z${formatSignedInches(
            ev.lowerZ
          )}) & marked Activated (Ctrl+Z to undo).`,
          "info"
        );
        this.advanceOrDismiss();
      });

      return;
    }

    // Fall Drop (3"+) Assist Card
    const ev = item.event;
    const poolDesc = describeDicePool("injury", this.diceMod);
    const armourPillsHtml = getArmourPillValues(ruleset.dice)
      .map(
        (arm) =>
          `<button type="button" class="mini-chip assist-arm-pill ${
            arm === this.armourMod ? "active" : ""
          }" data-ast-arm="${arm}">${arm === 0 ? "0" : `${arm}`}</button>`
      )
      .join("");

    const rollHtml = this.lastRoll
      ? this.renderRollResultHtml(this.lastRoll)
      : "";

    let applyBtnHtml = "";
    if (this.lastRoll) {
      if (this.lastRoll.outcome === "MINOR_HIT") {
        applyBtnHtml = `<button type="button" id="ast-apply-fall" class="action-btn brass-btn compact-btn">Apply Result (+1 Blood)</button>`;
      } else if (this.lastRoll.outcome === "DOWN") {
        applyBtnHtml = `<button type="button" id="ast-apply-fall" class="action-btn brass-btn compact-btn">Apply Result (+1 Blood &amp; Down)</button>`;
      } else if (this.lastRoll.outcome === "OUT_OF_ACTION") {
        applyBtnHtml = `<button type="button" id="ast-apply-fall" class="action-btn danger-btn compact-btn">Apply Result (Out of Action)</button>`;
      }
    }

    const dismissLabel =
      this.currentIdx + 1 < this.queue.length ? "Next →" : "Dismiss";

    this.rootEl.innerHTML = `
      <div class="assist-head assist-head-fall draggable-handle">
        <div class="assist-title-wrap">
          <span class="drag-grip" aria-hidden="true">⠿</span>
          <span class="assist-kicker fall-kicker">⬇ Fall Drop (−${ev.dropInches.toFixed(
            1
          )}")</span>
          ${stepBadge}
        </div>
        <div class="header-drag-actions">
          <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset position (or double-click header)">↺</button>
          <button type="button" id="ast-close" class="mini-btn" title="Dismiss (Esc)">✕</button>
        </div>
      </div>

      <div class="assist-unit-line" title="${escapeHtml(unitTitle)}">
        <strong>${escapeHtml(unitTitle)}</strong>
        <span class="assist-sub">${formatSignedInches(
          ev.fromZ
        )} → ${formatSignedInches(ev.toZ)} (+${ev.bonusInjuryDice}D Fall)</span>
      </div>

      <div class="assist-mod-row">
        <span class="assist-mod-lbl">Injury ±DICE</span>
        <div class="stepper-inline">
          <button type="button" id="ast-dice-dec" class="step-btn" ${
            this.diceMod <= MIN_DICE_MOD ? "disabled" : ""
          }>−</button>
          <strong class="dice-mod-readout ${
            this.diceMod > 0 ? "mod-pos" : this.diceMod < 0 ? "mod-neg" : ""
          }">${formatSignedInt(this.diceMod)} DICE</strong>
          <button type="button" id="ast-dice-inc" class="step-btn" ${
            this.diceMod >= MAX_DICE_MOD ? "disabled" : ""
          }>+</button>
        </div>
      </div>

      <div class="assist-mod-row">
        <span class="assist-mod-lbl">Armour</span>
        <div class="assist-armour-pills">${armourPillsHtml}</div>
      </div>

      <div class="assist-mod-row">
        <span class="assist-mod-lbl">Flat Mod</span>
        <div class="stepper-inline">
          <button type="button" id="ast-flat-dec" class="step-btn" ${
            this.flatMod <= MIN_FLAT_MOD ? "disabled" : ""
          }>−</button>
          <strong class="dice-flat-readout ${
            this.flatMod > 0 ? "mod-pos" : this.flatMod < 0 ? "mod-neg" : ""
          }">${formatSignedInt(this.flatMod)}</strong>
          <button type="button" id="ast-flat-inc" class="step-btn" ${
            this.flatMod >= MAX_FLAT_MOD ? "disabled" : ""
          }>+</button>
        </div>
      </div>

      ${rollHtml}

      <div class="assist-actions">
        <button type="button" id="ast-roll-fall" class="action-btn dice-roll-btn compact-btn">
          🎲 Roll Fall Injury (${poolDesc.poolSize}D6)
        </button>
        ${applyBtnHtml}
        <button type="button" id="ast-dismiss" class="action-btn ghost-btn compact-btn">
          ${dismissLabel}
        </button>
      </div>
    `;

    this.bindCommonControls();

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-ast-arm]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = Number(btn.dataset.astArm ?? "0");
          this.armourMod = clampArmourMod(val, ruleset.dice);
          this.render();
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-flat-dec")
      ?.addEventListener("click", () => {
        this.flatMod = clampInt(this.flatMod - 1, MIN_FLAT_MOD, MAX_FLAT_MOD);
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-flat-inc")
      ?.addEventListener("click", () => {
        this.flatMod = clampInt(this.flatMod + 1, MIN_FLAT_MOD, MAX_FLAT_MOD);
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-roll-fall")!
      .addEventListener("click", () => {
        const entry = rollDicePool({
          rulesetDice: ruleset.dice,
          mode: "injury",
          diceMod: this.diceMod,
          armourMod: this.armourMod,
          flatMod: this.flatMod,
          turn: this.store.getState().turn,
          actorLabel: `[${profile.code}] ${profile.name} (Fall -${ev.dropInches}")`,
        });
        this.store.recordRoll(entry);
        this.lastRoll = entry;
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-apply-fall")
      ?.addEventListener("click", () => {
        if (!this.lastRoll) return;
        if (this.lastRoll.outcome === "MINOR_HIT") {
          this.store.applyUnitOutcomePatch(profile.id, {
            markerDeltas: { blood: 1 },
          });
          this.callbacks.onToast(
            `Applied Fall Minor Hit (+1 Blood) to [${profile.code}] (Ctrl+Z to undo).`,
            "info"
          );
        } else if (this.lastRoll.outcome === "DOWN") {
          this.store.applyUnitOutcomePatch(profile.id, {
            markerDeltas: { blood: 1 },
            addFlags: ["down"],
          });
          this.callbacks.onToast(
            `Applied Fall Down (+1 Blood & Down) to [${profile.code}] (Ctrl+Z to undo).`,
            "info"
          );
        } else if (this.lastRoll.outcome === "OUT_OF_ACTION") {
          this.store.applyUnitOutcomePatch(profile.id, {
            addFlags: ["ooa"],
          });
          this.callbacks.onToast(
            `Applied Fall Out of Action to [${profile.code}] (Ctrl+Z to undo).`,
            "error"
          );
        }
        this.advanceOrDismiss();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-dismiss")!
      .addEventListener("click", () => this.advanceOrDismiss());
  }

  private bindCommonControls(): void {
    this.dragCtrl.clampIntoBounds();
    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-close")
      ?.addEventListener("click", () => this.dismiss());

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-dice-dec")
      ?.addEventListener("click", () => {
        this.diceMod = clampInt(this.diceMod - 1, MIN_DICE_MOD, MAX_DICE_MOD);
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-dice-inc")
      ?.addEventListener("click", () => {
        this.diceMod = clampInt(this.diceMod + 1, MIN_DICE_MOD, MAX_DICE_MOD);
        this.render();
      });
  }
}
