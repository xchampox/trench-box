import {
  clampArmourMod,
  clampInt,
  MAX_DICE_MOD,
  MAX_FLAT_MOD,
  MIN_DICE_MOD,
  MIN_FLAT_MOD,
  rollDicePool,
} from "../engine/dice";
import { getCompoundGroupPieces } from "../engine/geometry";
import type { EngineStore } from "../engine/state";
import type { DiceRollMode, UnitProfile } from "../engine/types";
import {
  createDefaultLoadoutEditorUIState,
  mountUnitLoadoutEditor,
} from "./loadoutEditor";
import {
  buildDzInspectorDOM,
  buildMarkerInspectorDOM,
  buildTerrainInspectorDOM,
  renderEmptyBoardInspector,
  updateDzInspectorValues,
  updateMarkerInspectorValues,
  updateTerrainInspectorValues,
  type EntityInspectorContext,
} from "./rightSidebar/entityInspectors";
import {
  buildRightSidebarDOMHtml,
  handleCopyStateJson,
  handleExportMatchFile,
  handleImportMatchFile,
  resolveRollActorContext,
  syncCheckpoints,
  syncDiceTray,
  syncMatchTracker,
  type MatchTrackerAndDiceElements,
} from "./rightSidebar/matchTrackerAndDiceTray";
import {
  buildUnitDatasheetParts,
  buildUnitInspectorDOM,
  resolveUnitInheritedWarbandRules,
  updateUnitInspectorValues,
  type PlayModeDatasheetContext,
  type PlayModeDatasheetUIState,
} from "./rightSidebar/playModeDatasheet";
import {
  bindBlurOnEnter,
  formatCompactActionRollSummary,
  formatCompactInjuryRollSummary,
  formatRollLogModeLabel,
  getRollLogModeBadgeClass,
  STANDARD_TERRAIN_TAGS,
  type InheritedWarbandRuleEntry,
  type RightSidebarCallbacks,
  type RightSidebarTab,
} from "./rightSidebar/types";
import {
  MAX_VISIBLE_BOT_TOASTS,
  MAX_VISIBLE_TOASTS,
  TOAST_HOVER_RESUME_MIN_MS,
  TOAST_RESOLUTION_DURATION_MS,
  TOAST_UI_TOGGLE_DURATION_MS,
  clearAllToasts,
  getToastDurationMs,
  isResolutionOutcomeToastMessage,
  mountHoverSafeToast,
  type ManagedToastHandle,
  type ToastTone,
} from "./toastManager";

export {
  MAX_VISIBLE_BOT_TOASTS,
  MAX_VISIBLE_TOASTS,
  TOAST_HOVER_RESUME_MIN_MS,
  TOAST_RESOLUTION_DURATION_MS,
  TOAST_UI_TOGGLE_DURATION_MS,
  clearAllToasts,
  formatCompactActionRollSummary,
  formatCompactInjuryRollSummary,
  formatRollLogModeLabel,
  getRollLogModeBadgeClass,
  getToastDurationMs,
  isResolutionOutcomeToastMessage,
  mountHoverSafeToast,
  resolveUnitInheritedWarbandRules,
  type InheritedWarbandRuleEntry,
  type ManagedToastHandle,
  type RightSidebarCallbacks,
  type RightSidebarTab,
  type ToastTone,
};

export class RightSidebar {
  private root: HTMLElement;
  private store: EngineStore;
  private callbacks: RightSidebarCallbacks;

  private activeTab: RightSidebarTab = "inspector";
  private lastAutoSwitchedSelectionKey = "none";
  private lastAutoSwitchedFocusSeq = -1;
  private shadeToggleBtn!: HTMLButtonElement;
  private shadeChevronEl!: HTMLSpanElement;
  private shadeBodyEl!: HTMLDivElement;
  private drawerScrollEl!: HTMLDivElement;

  // 1. Entity Inspector state
  private inspectorCardHeadEl!: HTMLDivElement;
  private inspectorBodyEl!: HTMLDivElement;
  private inspectorBadgeEl!: HTMLSpanElement;
  private renderedEntityKey = "";
  private renderedUnitLoadoutKey = "";
  private datasheetUi: PlayModeDatasheetUIState = {
    sandboxDrawerOpen: true,
    battlekitDrawerOpen: true,
    campaignDrawerOpen: false,
    flagsDrawerOpen: false,
    loadoutUiState: createDefaultLoadoutEditorUIState(),
  };
  private lastSandboxModeIsMatch: boolean | null = null;
  private lastFlagsUnitId: string | null = null;
  private renderedCarrierUnitIdsKey = "";
  private renderedTerrainTagsKey = "";

  // 2. Match Tracker & Checkpoints / File I/O elements
  private trackerEls!: MatchTrackerAndDiceElements;
  private turnNextBtn!: HTMLButtonElement;
  private advanceTurnBtn!: HTMLButtonElement;
  private poolKeyInput!: HTMLInputElement;
  private importFileInput!: HTMLInputElement;

  // 3. Dice & Bloodbath Tray state
  private diceMode: DiceRollMode = "action";
  private diceMod = 0;
  private armourMod = 0;
  private flatMod = 0;
  private diceTrayCardEl!: HTMLElement;

  constructor(
    container: HTMLElement,
    store: EngineStore,
    callbacks: RightSidebarCallbacks
  ) {
    this.root = container;
    this.store = store;
    this.callbacks = callbacks;

    this.buildDOM();
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  private getInspectorContext(): EntityInspectorContext {
    return {
      inspectorBodyEl: this.inspectorBodyEl,
      store: this.store,
      callbacks: this.callbacks,
    };
  }

  private getDatasheetContext(): PlayModeDatasheetContext {
    return {
      inspectorBodyEl: this.inspectorBodyEl,
      store: this.store,
      callbacks: this.callbacks,
      ui: this.datasheetUi ?? {
        sandboxDrawerOpen: true,
        battlekitDrawerOpen: true,
        campaignDrawerOpen: false,
        flagsDrawerOpen: false,
        loadoutUiState: createDefaultLoadoutEditorUIState(),
      },
      applySandboxDrawerOpenState: (unitId, open, opts) =>
        this.applySandboxDrawerOpenState(unitId, open, opts),
      prefillActionRoll: (clampedDiceMod) => {
        this.diceMode = "action";
        this.diceMod = clampedDiceMod;
        this.syncDiceTray();
        this.flashAndRevealDiceTray();
      },
      prefillArmourRoll: (clampedArmour) => {
        if (this.diceMode === "action") {
          this.diceMode = "injury";
        }
        this.armourMod = clampedArmour;
        this.syncDiceTray();
        this.flashAndRevealDiceTray();
        return this.diceMode === "bloodbath" ? "bloodbath" : "injury";
      },
    };
  }

  /** @internal Retained for direct prototype datasheet inspection in tests. */
  buildUnitDatasheetParts(profile: UnitProfile) {
    return buildUnitDatasheetParts(this.getDatasheetContext(), profile);
  }

  private buildDOM(): void {
    this.root.innerHTML = buildRightSidebarDOMHtml(this.store);

    this.shadeToggleBtn = this.root.querySelector<HTMLButtonElement>(
      "#right-sidebar-shade-toggle"
    )!;
    this.shadeChevronEl = this.shadeToggleBtn.querySelector<HTMLSpanElement>(
      ".dock-shade-chevron"
    )!;
    this.shadeBodyEl =
      this.root.querySelector<HTMLDivElement>("#right-sidebar-body")!;
    this.drawerScrollEl =
      this.root.querySelector<HTMLDivElement>(".drawer-scroll")!;

    this.inspectorCardHeadEl = this.root.querySelector<HTMLDivElement>(
      "#rs-inspector-card-head"
    )!;
    this.inspectorBodyEl =
      this.root.querySelector<HTMLDivElement>("#rs-inspector-body")!;
    this.inspectorBadgeEl = this.root.querySelector<HTMLSpanElement>(
      "#rs-inspector-kind-badge"
    )!;

    this.turnNextBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-turn-next")!;
    this.advanceTurnBtn = this.root.querySelector<HTMLButtonElement>(
      "#rs-next-turn-clear"
    )!;
    this.poolKeyInput =
      this.root.querySelector<HTMLInputElement>("#rs-pool-key-input")!;
    this.importFileInput = this.root.querySelector<HTMLInputElement>(
      "#rs-import-file-input"
    )!;
    this.diceTrayCardEl =
      this.root.querySelector<HTMLElement>(".dice-tray-card")!;

    this.trackerEls = {
      turnLabelEl: this.root.querySelector<HTMLSpanElement>("#rs-turn-label")!,
      turnPrevBtn: this.root.querySelector<HTMLButtonElement>("#rs-turn-prev")!,
      southNameInput:
        this.root.querySelector<HTMLInputElement>("#rs-south-name")!,
      northNameInput:
        this.root.querySelector<HTMLInputElement>("#rs-north-name")!,
      southVpValEl: this.root.querySelector<HTMLSpanElement>("#rs-south-vp")!,
      northVpValEl: this.root.querySelector<HTMLSpanElement>("#rs-north-vp")!,
      southDeedsValEl:
        this.root.querySelector<HTMLSpanElement>("#rs-south-deeds")!,
      northDeedsValEl:
        this.root.querySelector<HTMLSpanElement>("#rs-north-deeds")!,
      southUnitCountEl: this.root.querySelector<HTMLDivElement>(
        "#rs-south-unit-count"
      )!,
      northUnitCountEl: this.root.querySelector<HTMLDivElement>(
        "#rs-north-unit-count"
      )!,
      southBoardMarkersEl: this.root.querySelector<HTMLDivElement>(
        "#rs-south-board-markers"
      )!,
      northBoardMarkersEl: this.root.querySelector<HTMLDivElement>(
        "#rs-north-board-markers"
      )!,
      poolsListEl: this.root.querySelector<HTMLDivElement>("#rs-pools-list")!,
      matchNoteInput:
        this.root.querySelector<HTMLInputElement>("#rs-match-note")!,
      ckptNameInput:
        this.root.querySelector<HTMLInputElement>("#rs-ckpt-name")!,
      ckptSaveBtn: this.root.querySelector<HTMLButtonElement>("#rs-ckpt-save")!,
      ckptListEl: this.root.querySelector<HTMLDivElement>("#rs-ckpt-list")!,
      diceActorBadgeEl: this.root.querySelector<HTMLSpanElement>(
        "#rs-dice-actor-badge"
      )!,
      diceThresholdsHintEl: this.root.querySelector<HTMLDivElement>(
        "#rs-dice-thresholds-hint"
      )!,
      diceModDecBtn:
        this.root.querySelector<HTMLButtonElement>("#rs-dice-mod-dec")!,
      diceModIncBtn:
        this.root.querySelector<HTMLButtonElement>("#rs-dice-mod-inc")!,
      diceModValEl: this.root.querySelector<HTMLElement>("#rs-dice-mod-val")!,
      dicePoolDescEl:
        this.root.querySelector<HTMLDivElement>("#rs-dice-pool-desc")!,
      diceArmourBlockEl: this.root.querySelector<HTMLDivElement>(
        "#rs-dice-armour-block"
      )!,
      flatModDecBtn:
        this.root.querySelector<HTMLButtonElement>("#rs-flat-mod-dec")!,
      flatModIncBtn:
        this.root.querySelector<HTMLButtonElement>("#rs-flat-mod-inc")!,
      flatModValEl: this.root.querySelector<HTMLElement>("#rs-flat-mod-val")!,
      diceRollBtn:
        this.root.querySelector<HTMLButtonElement>("#rs-dice-roll-btn")!,
      diceResetBtn:
        this.root.querySelector<HTMLButtonElement>("#rs-dice-reset-btn")!,
      diceLatestEl: this.root.querySelector<HTMLDivElement>("#rs-dice-latest")!,
      diceHistoryCountEl: this.root.querySelector<HTMLSpanElement>(
        "#rs-dice-history-count"
      )!,
      diceClearLogBtn:
        this.root.querySelector<HTMLButtonElement>("#rs-dice-clear-log")!,
      diceHistoryListEl: this.root.querySelector<HTMLDivElement>(
        "#rs-dice-history-list"
      )!,
      combatLogCountEl: this.root.querySelector<HTMLSpanElement>(
        "#rs-combat-log-count"
      )!,
      combatLogClearBtn: this.root.querySelector<HTMLButtonElement>(
        "#rs-combat-clear-log"
      )!,
      combatLogListEl: this.root.querySelector<HTMLDivElement>(
        "#rs-combat-log-list"
      )!,
    };

    this.trackerEls.combatLogClearBtn.addEventListener("click", () => {
      this.store.clearCombatLog();
    });

    this.bindStaticEvents();
  }

  isCollapsed(): boolean {
    return this.root.classList.contains("collapsed");
  }

  getActiveTab(): RightSidebarTab {
    return this.activeTab;
  }

  private syncShadeHeader(): void {
    const collapsed = this.isCollapsed();
    this.shadeToggleBtn.setAttribute(
      "aria-expanded",
      collapsed ? "false" : "true"
    );
    this.shadeChevronEl.textContent = collapsed ? "▴" : "▾";
    this.shadeBodyEl.classList.toggle("is-shaded", collapsed);
  }

  private notifyLayoutResize(): void {
    this.callbacks.onLayoutResize?.();
    if (typeof window !== "undefined") {
      if (typeof window.dispatchEvent === "function") {
        const ev =
          typeof Event !== "undefined"
            ? new Event("resize")
            : ({ type: "resize" } as Event);
        window.dispatchEvent(ev);
      }
      window.requestAnimationFrame?.(() => {
        this.callbacks.onLayoutResize?.();
      });
    }
  }

  setCollapsed(
    collapsed: boolean,
    opts?: { suppressCallbacks?: boolean }
  ): void {
    const changed = this.isCollapsed() !== collapsed;
    this.root.classList.toggle("collapsed", collapsed);
    this.syncShadeHeader();
    if (changed && !opts?.suppressCallbacks) {
      this.notifyLayoutResize();
    }
  }

  toggleCollapsed(): void {
    this.setCollapsed(!this.isCollapsed());
  }

  setActiveTab(tab: RightSidebarTab, opts?: { expand?: boolean }): void {
    if (opts?.expand !== false && this.isCollapsed()) {
      this.setCollapsed(false);
    }
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.root
      .querySelectorAll<HTMLButtonElement>("[data-rs-tab]")
      .forEach((btn) => {
        const isCurrent = btn.dataset.rsTab === tab;
        btn.classList.toggle("active", isCurrent);
        btn.setAttribute("aria-selected", isCurrent ? "true" : "false");
      });

    this.root
      .querySelector<HTMLDivElement>("#rs-tab-inspector")
      ?.classList.toggle("hidden", tab !== "inspector");
    this.root
      .querySelector<HTMLDivElement>("#rs-tab-match")
      ?.classList.toggle("hidden", tab !== "match");
    this.root
      .querySelector<HTMLDivElement>("#rs-tab-dice-log")
      ?.classList.toggle("hidden", tab !== "dice_log");

    if (this.drawerScrollEl) {
      this.drawerScrollEl.scrollTop = 0;
    }
  }

  private bindStaticEvents(): void {
    this.shadeToggleBtn.addEventListener("click", () => {
      this.toggleCollapsed();
    });

    // 1-Click Top Sidebar Tabs
    this.root
      .querySelectorAll<HTMLButtonElement>("[data-rs-tab]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextTab = btn.dataset.rsTab as RightSidebarTab;
          if (
            nextTab === "inspector" ||
            nextTab === "match" ||
            nextTab === "dice_log"
          ) {
            this.setActiveTab(nextTab);
          }
        });
      });

    // Match Tracker controls
    this.trackerEls.turnPrevBtn.addEventListener("click", () => {
      const t = this.store.getState().turn;
      if (t > 1) {
        this.store.updateMatchMeta({ turn: t - 1 });
      }
    });

    this.turnNextBtn.addEventListener("click", () => {
      this.store.updateMatchMeta({ turn: this.store.getState().turn + 1 });
    });

    this.advanceTurnBtn.addEventListener("click", () => {
      this.store.advanceTurnAndClearActivated();
      this.callbacks.onToast(
        `Advanced to Turn ${this.store.getState().turn} & cleared Activated flags.`,
        "info"
      );
    });

    bindBlurOnEnter(this.trackerEls.southNameInput);
    this.trackerEls.southNameInput.addEventListener("change", () => {
      this.store.updateMatchMeta({
        rosterNames: { south: this.trackerEls.southNameInput.value },
      });
    });

    bindBlurOnEnter(this.trackerEls.northNameInput);
    this.trackerEls.northNameInput.addEventListener("change", () => {
      this.store.updateMatchMeta({
        rosterNames: { north: this.trackerEls.northNameInput.value },
      });
    });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-vp-step]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [side, deltaStr] = (btn.dataset.vpStep ?? "").split(":");
          const delta = Number(deltaStr);
          const s = this.store.getState();
          if (side === "south") {
            this.store.updateMatchMeta({
              vp: { south: Math.max(0, s.vp.south + delta) },
            });
          } else if (side === "north") {
            this.store.updateMatchMeta({
              vp: { north: Math.max(0, s.vp.north + delta) },
            });
          }
        });
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-deeds-step]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [side, deltaStr] = (btn.dataset.deedsStep ?? "").split(":");
          const delta = Number(deltaStr);
          const s = this.store.getState();
          if (side === "south") {
            this.store.updateMatchMeta({
              deedsVp: { south: Math.max(0, s.deedsVp.south + delta) },
            });
          } else if (side === "north") {
            this.store.updateMatchMeta({
              deedsVp: { north: Math.max(0, s.deedsVp.north + delta) },
            });
          }
        });
      });

    const addPoolForBothSides = (rawKey: string): void => {
      const key = rawKey.trim();
      if (!key) return;
      const s = this.store.getState();
      if (!(key in s.sidePools.south)) {
        this.store.setSidePoolValue("south", key, 0);
      }
      if (!(key in s.sidePools.north)) {
        this.store.setSidePoolValue("north", key, 0);
      }
    };

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-add-pool-preset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          addPoolForBothSides(btn.dataset.addPoolPreset ?? "");
        });
      });

    bindBlurOnEnter(this.poolKeyInput);
    this.root
      .querySelector<HTMLButtonElement>("#rs-pool-add-btn")!
      .addEventListener("click", () => {
        addPoolForBothSides(this.poolKeyInput.value);
        this.poolKeyInput.value = "";
      });

    bindBlurOnEnter(this.trackerEls.matchNoteInput);
    this.trackerEls.matchNoteInput.addEventListener("change", () => {
      this.store.updateMatchMeta({ note: this.trackerEls.matchNoteInput.value });
    });

    // Save / Bridge controls
    bindBlurOnEnter(this.trackerEls.ckptNameInput);
    this.trackerEls.ckptSaveBtn.addEventListener("click", () => {
      const res = this.store.saveCheckpoint(this.trackerEls.ckptNameInput.value);
      if (!res.ok) {
        this.callbacks.onToast(res.error, "error");
        return;
      }
      this.trackerEls.ckptNameInput.value = "";
      this.callbacks.onToast(
        `Saved checkpoint "${res.slot.name}".`,
        "success"
      );
    });

    this.root
      .querySelector<HTMLButtonElement>("#rs-export-file")!
      .addEventListener("click", () =>
        handleExportMatchFile(this.store, this.callbacks)
      );

    this.root
      .querySelector<HTMLButtonElement>("#rs-import-file-btn")!
      .addEventListener("click", () => this.importFileInput.click());

    this.importFileInput.addEventListener("change", () => {
      void handleImportMatchFile(
        this.store,
        this.callbacks,
        this.importFileInput
      );
    });

    this.root
      .querySelector<HTMLButtonElement>("#rs-copy-state")!
      .addEventListener("click", () => {
        void handleCopyStateJson(this.store, this.callbacks);
      });

    this.root
      .querySelector<HTMLButtonElement>("#rs-paste-state")!
      .addEventListener("click", () => {
        this.callbacks.onOpenPasteModal();
      });

    // Dice & Bloodbath Tray controls
    this.root
      .querySelectorAll<HTMLButtonElement>("[data-dice-mode]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextMode = btn.dataset.diceMode as DiceRollMode;
          if (
            nextMode === "action" ||
            nextMode === "injury" ||
            nextMode === "bloodbath"
          ) {
            this.diceMode = nextMode;
            this.syncDiceTray();
          }
        });
      });

    this.trackerEls.diceModDecBtn.addEventListener("click", () => {
      this.diceMod = clampInt(this.diceMod - 1, MIN_DICE_MOD, MAX_DICE_MOD);
      this.syncDiceTray();
    });

    this.trackerEls.diceModIncBtn.addEventListener("click", () => {
      this.diceMod = clampInt(this.diceMod + 1, MIN_DICE_MOD, MAX_DICE_MOD);
      this.syncDiceTray();
    });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-dice-quick-mod]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = Number(btn.dataset.diceQuickMod ?? "0");
          this.diceMod = clampInt(val, MIN_DICE_MOD, MAX_DICE_MOD);
          this.syncDiceTray();
        });
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-dice-armour]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = Number(btn.dataset.diceArmour ?? "0");
          this.armourMod = clampArmourMod(val, this.store.getRuleset().dice);
          this.syncDiceTray();
        });
      });

    this.trackerEls.flatModDecBtn.addEventListener("click", () => {
      this.flatMod = clampInt(this.flatMod - 1, MIN_FLAT_MOD, MAX_FLAT_MOD);
      this.syncDiceTray();
    });

    this.trackerEls.flatModIncBtn.addEventListener("click", () => {
      this.flatMod = clampInt(this.flatMod + 1, MIN_FLAT_MOD, MAX_FLAT_MOD);
      this.syncDiceTray();
    });

    this.trackerEls.diceResetBtn.addEventListener("click", () => {
      this.diceMod = 0;
      this.armourMod = 0;
      this.flatMod = 0;
      this.syncDiceTray();
    });

    this.trackerEls.diceRollBtn.addEventListener("click", () => {
      this.handleExecuteRoll();
    });

    this.trackerEls.diceClearLogBtn.addEventListener("click", () => {
      if (this.store.getState().rollLog.length === 0) return;
      this.store.clearRollLog();
      this.callbacks.onToast(
        "Cleared roll history (press Ctrl+Z to undo).",
        "info"
      );
    });
  }

  private syncFromStore(): void {
    this.syncShadeHeader();
    const sel = this.store.getSelection();
    const selKey = sel ? `${sel.kind}:${sel.id}` : "none";
    const focusSeq = this.store.getSelectionFocusSeq();
    if (
      selKey !== this.lastAutoSwitchedSelectionKey ||
      focusSeq !== this.lastAutoSwitchedFocusSeq
    ) {
      this.lastAutoSwitchedSelectionKey = selKey;
      this.lastAutoSwitchedFocusSeq = focusSeq;
      if (sel !== null && this.activeTab !== "inspector") {
        this.setActiveTab("inspector", { expand: false });
      }
    }

    this.syncEntityInspector();
    syncMatchTracker(this.store, this.trackerEls);
    syncCheckpoints(this.store, this.callbacks, this.trackerEls);
    this.syncDiceTray();
  }

  private getAllBoardUnits(): UnitProfile[] {
    const state = this.store.getState();
    return [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ].filter((p) => Boolean(state.units[p.id]));
  }

  private syncSandboxModeDefault(): boolean {
    const isActiveMatch = this.store.getState().matchConfig != null;
    if (this.lastSandboxModeIsMatch !== isActiveMatch) {
      this.lastSandboxModeIsMatch = isActiveMatch;
      this.datasheetUi.sandboxDrawerOpen = !isActiveMatch;
      this.datasheetUi.campaignDrawerOpen = !isActiveMatch;
      return true;
    }
    return false;
  }

  private applySandboxDrawerOpenState(
    unitId: string,
    open: boolean,
    opts?: { scrollToLoadout?: boolean }
  ): void {
    this.datasheetUi.sandboxDrawerOpen = open;
    const drawerEl = this.inspectorBodyEl.querySelector<HTMLElement>(
      "#ui-sandbox-drawer"
    );
    const toggleBtn = this.inspectorBodyEl.querySelector<HTMLButtonElement>(
      "#ui-sandbox-drawer-toggle"
    );
    const chevEl = this.inspectorBodyEl.querySelector<HTMLSpanElement>(
      ".rs-sandbox-drawer-chev"
    );
    const bodyEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-sandbox-drawer-body"
    );
    const loadoutMountEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-loadout-editor-mount"
    );

    if (drawerEl) {
      drawerEl.setAttribute("data-open", open ? "true" : "false");
      drawerEl.classList.toggle("is-open", open);
    }
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    }
    if (chevEl) {
      chevEl.textContent = open ? "▾" : "▸";
    }
    if (bodyEl) {
      bodyEl.classList.toggle("hidden", !open);
    }

    if (loadoutMountEl) {
      if (open) {
        if (loadoutMountEl.children.length === 0) {
          mountUnitLoadoutEditor(
            loadoutMountEl,
            this.store,
            unitId,
            this.datasheetUi.loadoutUiState,
            (msg, tone) => this.callbacks.onToast(msg, tone)
          );
        }
      } else {
        loadoutMountEl.innerHTML = "";
      }
    }

    if (open && opts?.scrollToLoadout) {
      (loadoutMountEl ?? drawerEl)?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  }

  private flashAndRevealDiceTray(): void {
    this.setActiveTab("dice_log");
    this.diceTrayCardEl.classList.remove("prefill-flash");
    void this.diceTrayCardEl.offsetWidth;
    this.diceTrayCardEl.classList.add("prefill-flash");
    this.diceTrayCardEl.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
    });
  }

  private syncEntityInspector(): void {
    const state = this.store.getState();
    const sel = this.store.getSelection();
    const sandboxModeChanged = this.syncSandboxModeDefault();

    this.inspectorCardHeadEl.classList.toggle("hidden", sel?.kind === "unit");

    if (!sel) {
      if (this.renderedEntityKey !== "none") {
        this.callbacks.onHoverPartnerUnit?.(null);
      }
      this.inspectorBadgeEl.textContent = "BOARD";
      this.renderedEntityKey = "none";
      renderEmptyBoardInspector(
        this.getInspectorContext(),
        this.getAllBoardUnits().length
      );
      return;
    }

    const nextKey = `${sel.kind}:${sel.id}`;

    if (sel.kind === "unit") {
      const profile = this.store.findUnitProfile(sel.id);
      if (!profile) return;
      const u = state.units[sel.id] ?? null;
      const isDeployed = Boolean(u);
      const unitDomKey = `${nextKey}:${isDeployed ? "board" : "bench"}`;

      if (this.lastFlagsUnitId !== profile.id) {
        this.lastFlagsUnitId = profile.id;
        this.datasheetUi.flagsDrawerOpen = false;
      }

      this.inspectorBadgeEl.textContent = isDeployed
        ? `${profile.side.toUpperCase()} UNIT`
        : `${profile.side.toUpperCase()} • BENCH`;
      const loadoutKey = JSON.stringify({
        fid: profile.factionId ?? state.rosters[profile.side].faction ?? "",
        sb: Boolean(profile.sandboxLoadoutOverride),
        ld: profile.loadout ?? null,
        pu: profile.purchasedUpgrades ?? [],
        st: profile.stats ?? null,
        kw: profile.keywords,
        ft: `${u?.fireteamId ?? profile.fireteamId ?? ""}:${
          u?.fireteamPartnerId ?? profile.fireteamPartnerId ?? ""
        }`,
      });
      const dsCtx = this.getDatasheetContext();
      if (
        this.renderedEntityKey !== unitDomKey ||
        this.renderedUnitLoadoutKey !== loadoutKey
      ) {
        this.callbacks.onHoverPartnerUnit?.(null);
        this.renderedEntityKey = unitDomKey;
        this.renderedUnitLoadoutKey = loadoutKey;
        buildUnitInspectorDOM(dsCtx, profile.id, isDeployed);
      } else if (sandboxModeChanged) {
        this.applySandboxDrawerOpenState(
          profile.id,
          this.datasheetUi.sandboxDrawerOpen
        );
      }
      updateUnitInspectorValues(dsCtx, profile, u);
      return;
    }

    if (sel.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === sel.id);
      if (!piece) return;

      const groupPieces = getCompoundGroupPieces(piece.id, state.terrain);
      const isCompound = groupPieces.length > 1 && Boolean(piece.compoundId);
      this.inspectorBadgeEl.textContent = isCompound
        ? piece.locked
          ? "COMPOUND 🔒"
          : "COMPOUND"
        : piece.locked
        ? "TERRAIN 🔒"
        : "TERRAIN";
      const allTags = Array.from(
        new Set([...STANDARD_TERRAIN_TAGS, ...piece.tags])
      );
      const tagsKey = [
        allTags.join("|"),
        piece.compoundId ?? "",
        groupPieces.map((p) => p.id).join(","),
        this.store.getTerrainSinglePartEditMode() ? "single" : "group",
      ].join("::");
      const iCtx = this.getInspectorContext();
      if (
        this.renderedEntityKey !== nextKey ||
        this.renderedTerrainTagsKey !== tagsKey
      ) {
        this.renderedEntityKey = nextKey;
        this.renderedTerrainTagsKey = tagsKey;
        buildTerrainInspectorDOM(iCtx, piece.id, allTags);
      }
      updateTerrainInspectorValues(iCtx, piece.id);
      return;
    }

    if (sel.kind === "marker") {
      const marker = state.scenarioMarkers.find((m) => m.id === sel.id);
      if (!marker) return;

      this.inspectorBadgeEl.textContent = "MARKER";
      const units = this.getAllBoardUnits();
      const unitsKey = units.map((u) => `${u.id}:${u.code}:${u.name}`).join("|");
      const iCtx = this.getInspectorContext();
      if (
        this.renderedEntityKey !== nextKey ||
        this.renderedCarrierUnitIdsKey !== unitsKey
      ) {
        this.renderedEntityKey = nextKey;
        this.renderedCarrierUnitIdsKey = unitsKey;
        buildMarkerInspectorDOM(iCtx, marker.id, units);
      }
      updateMarkerInspectorValues(iCtx, marker.id);
      return;
    }

    if (sel.kind === "dz") {
      const dz = state.deploymentZones.find((d) => d.id === sel.id);
      if (!dz) return;

      this.inspectorBadgeEl.textContent = "DEPLOY ZONE";
      const iCtx = this.getInspectorContext();
      if (this.renderedEntityKey !== nextKey) {
        this.renderedEntityKey = nextKey;
        buildDzInspectorDOM(iCtx, dz.id);
      }
      updateDzInspectorValues(iCtx, dz.id);
    }
  }

  private handleExecuteRoll(): void {
    const state = this.store.getState();
    const rulesetDice = this.store.getRuleset().dice;
    const { actorLabel } = resolveRollActorContext(this.store);

    const entry = rollDicePool({
      rulesetDice,
      mode: this.diceMode,
      diceMod: this.diceMod,
      armourMod: this.diceMode === "action" ? 0 : this.armourMod,
      flatMod: this.flatMod,
      turn: state.turn,
      actorLabel,
    });

    this.store.recordRoll(entry);
  }

  private syncDiceTray(): void {
    syncDiceTray(this.root, this.store, this.trackerEls, {
      diceMode: this.diceMode,
      diceMod: this.diceMod,
      armourMod: this.armourMod,
      flatMod: this.flatMod,
    });
  }
}
