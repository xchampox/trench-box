import {
  hashSeedInput,
  initializeScenarioMatch,
  lockTerrainAndBeginDzRollOff,
} from "../engine/matchLoop";
import type { EngineStore } from "../engine/state";
import type {
  BattlefieldArchetypeId,
  MatchSymmetryMode,
  Side,
  SideControllerKind,
  TerrainPiece,
  UnitProfile,
} from "../engine/types";
import {
  classifyUnitUnscriptedNotices,
  computeReserveStatusSummary,
  parseTrenchCompanionWarband,
  UNSCRIPTED_BASE_BANNER,
  type ReserveResolutionStatus,
  type ReserveStatusSummary,
  type UnscriptedNotice,
} from "../importers/trenchCompanion";
import {
  applyFireteamPairingsToProfiles,
  canDemoteHuntForHeroesUnit,
  checkHuntForHeroesEliteRosterWarning,
  computeRelicHuntModelWeight,
  countSupplyRaidForceModels,
  enforceHuntForHeroesMandatoryElites,
  evaluatePairEligibility,
  extractInitialKeywordMarkers,
  formatFireteamPairKindLabel,
  formatFireteamShortTag,
  generateVerifiedBattlefield,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  listRegisteredScenarios,
  readSupplyRaidData,
  resolveEffectiveUnitKeywords,
  STARTER_WARBAND_PRESETS_V1_1,
  toggleSupplyRaidTiedRoles,
  validateSideFireteamPairings,
  validateWarbandRoster,
  type GeneratedBattlefieldResult,
} from "../rulesets/v1_0";
import type { RulesetConstants } from "../engine/types";

/**
 * Scenario VIII (*From Below*, Rulebook pp. 15 & 91): half of a Warband's model
 * count always rounds UP (`Math.ceil(totalModels / 2)`).
 */
export function computeHalfForceTargetCount(totalModels: number): number {
  const n = Math.max(0, Math.round(totalModels));
  return n === 0 ? 0 : Math.ceil(n / 2);
}

/**
 * Deterministically selects model indices to bench for Scenario VIII's 1-click
 * `[✂ Bench Half]` helper: benches lowest-cost non-`LEADER`/non-`ELITE` troops
 * first until `Math.ceil(N / 2)` active models remain.
 */
export function selectHalfForceBenchIndices(
  models: ReadonlyArray<{
    index: number;
    profile: UnitProfile;
    ducats: number;
    glory: number;
  }>,
  ruleset: RulesetConstants,
  factionId?: string
): Set<number> {
  const total = models.length;
  const targetActive = computeHalfForceTargetCount(total);
  const toBenchCount = Math.max(0, total - targetActive);
  if (toBenchCount === 0) return new Set();

  const ranked = models.map((m) => {
    const effFid = m.profile.factionId ?? factionId ?? null;
    const kws = resolveEffectiveUnitKeywords(
      undefined,
      ruleset.catalog,
      effFid,
      m.profile
    );
    const isLeader = kws.has("LEADER");
    const isElite = kws.has("ELITE");
    // Lower tier = benched first: 0 = regular troop, 1 = non-LEADER ELITE, 2 = LEADER
    const priorityTier = isLeader ? 2 : isElite ? 1 : 0;
    const effCost = m.ducats + m.glory * 35;
    return { index: m.index, priorityTier, effCost };
  });

  ranked.sort(
    (a, b) =>
      a.priorityTier - b.priorityTier ||
      a.effCost - b.effCost ||
      b.index - a.index
  );

  return new Set(ranked.slice(0, toBenchCount).map((r) => r.index));
}
import { attemptClipboardWarbandImport } from "./clipboardImport";
import type { ToastTone } from "./rightSidebar";

export type SetupLaunchMode = "scenario_match" | "standalone_map";

export interface PreGameSetupPanelCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onFitBoard: () => void;
  onOpenSpawner?: () => void;
  onMatchOrMapApplied?: () => void;
  onStandaloneOpenChanged?: (open: boolean) => void;
  onDoneStandalone?: () => void;
  onHoverPartnerUnit?: (
    partnerUnitId: string | null,
    anchorUnitId?: string | null
  ) => void;
}

interface ForceChoiceOption {
  key: string;
  kind: "preset" | "board" | "fixture" | "custom_json";
  label: string;
  presetId?: string;
  rawJson?: string;
}

interface ForceSlotModelEntry {
  index: number;
  profile: UnitProfile;
  code: string;
  customName: string;
  archetype: string;
  ducats: number;
  glory: number;
  autoBenched: boolean;
  benched: boolean;
  unscriptedNotices: UnscriptedNotice[];
}

interface CachedSidePool {
  sourceSignature: string;
  name: string;
  faction?: string;
  isCampaignRoster: boolean;
  exportedDucatRating?: number;
  exportedGloryRating?: number;
  reserveResolution?: ReserveResolutionStatus;
  autoBenchedCount: number;
  models: ForceSlotModelEntry[];
}

interface ResolvedForceRoster {
  name: string;
  faction?: string;
  /** Strictly Active (`!benched`) profiles ready for match spawning. */
  profiles: UnitProfile[];
  /** Full imported/selected unit pool (Active + Bench) for pre-match picking. */
  allModels: ForceSlotModelEntry[];
  reserveSummary: ReserveStatusSummary;
  reserveResolution?: ReserveResolutionStatus;
  summaryText: string;
  isLegalV11: boolean;
  isCampaignRoster?: boolean;
  campaignDucatRating?: number;
  campaignGloryRating?: number;
  violations: string[];
  unscriptedNoticeCount: number;
  unscriptedUnitSummaries: Array<{
    code: string;
    name: string;
    notices: UnscriptedNotice[];
  }>;
}

const WARBAND_FIXTURE_RAW_MAP = import.meta.glob<string>(
  "/tests/fixtures/warbands/*.json",
  { query: "?raw", import: "default", eager: true }
);

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function computeTerrainGeometrySignature(
  terrain: readonly TerrainPiece[]
): string {
  return terrain
    .map((t) => {
      const pts = t.points
        .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
        .join(";");
      return `${t.id}|${t.floorZ}|${t.blockingZ}|${pts}`;
    })
    .join("::");
}

function shouldAutoExpandRosterDrawer(resolved: ResolvedForceRoster): boolean {
  const rs = resolved.reserveSummary;
  return (
    resolved.reserveResolution === "ambiguous_spillover" ||
    resolved.reserveResolution === "unmatched_spillover" ||
    rs.benchedCount > 0 ||
    rs.hasAutoBench ||
    rs.activeCount === 0
  );
}

/**
 * Live inline Left-Dock Pre-Game & `terrain_review` Setup Workspace.
 * Retires the blocking `MatchSetupModal` overlay so players see and tweak the
 * battlefield, Scenario, Size, Archetype, Symmetry, Seed, and South/North Forces
 * (Presets, Clipboard JSON, .json File, Active ↔ Bench reserves) live in the ~350px
 * Left Tactical Dock without hiding the canvas.
 */
export class PreGameSetupPanel {
  private rootEl: HTMLDivElement;
  private store: EngineStore;
  private callbacks: PreGameSetupPanelCallbacks;

  private launchMode: SetupLaunchMode = "scenario_match";
  private standaloneOpen = false;

  private scenarioId = "claim_no_mans_land";
  private boardSize: 36 | 48 = 36;
  private archetype: BattlefieldArchetypeId = "no_mans_land";
  private symmetry: MatchSymmetryMode = "rotational_180";
  private seedInput = "101";
  private anchorObjectivesInSandbox = true;

  private terrainBuilderSide: Side = "south";
  private hasManualTerrainEditSinceGen = false;
  private lastGeneratedTerrainSig = "";
  private lastSyncedConfigKey = "";
  private isInternalStoreMutation = false;

  private southForceKey = "preset:new_antioch_800";
  private northForceKey = "preset:court_pride_800";
  private controllers: { south: SideControllerKind; north: SideControllerKind } =
    { south: "human", north: "ai" };
  private customJsonBySide: Record<Side, string> = { south: "", north: "" };
  private customEditorOpenSide: Side | null = null;
  private clipboardStatusBySide: Record<
    Side,
    { tone: "ok" | "warn"; text: string } | null
  > = { south: null, north: null };
  private poolCacheBySide: Record<Side, CachedSidePool | null> = {
    south: null,
    north: null,
  };
  private rosterDrawerOpenOverride: Record<Side, boolean | null> = {
    south: null,
    north: null,
  };
  private partnerHighlightActive = false;
  private auditDetailsOpen = false;

  private lastGeneratedPreview: GeneratedBattlefieldResult | null = null;
  private lastAuditSignature = "";

  constructor(
    mountContainer: HTMLElement,
    store: EngineStore,
    callbacks: PreGameSetupPanelCallbacks
  ) {
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "pregame-setup-panel";
    this.rootEl.className = "pgs-root hidden";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Pre-Game Match & Map Setup");
    mountContainer.appendChild(this.rootEl);

    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("wheel", (e) => e.stopPropagation());

    // Silent on blank sandbox boot; only syncs/renders once terrain_review or standalone opens.
    this.store.subscribe(() => this.handleStoreUpdate());
  }

  getRootEl(): HTMLDivElement {
    return this.rootEl;
  }

  getMode(): SetupLaunchMode {
    return this.launchMode;
  }

  isStandaloneOpen(): boolean {
    return this.standaloneOpen;
  }

  isOpen(): boolean {
    const state = this.store.getState();
    const inTerrainReview = Boolean(
      state.matchConfig && state.scenarioState?.phase === "terrain_review"
    );
    return inTerrainReview || this.standaloneOpen;
  }

  /**
   * Opens the live Left-Dock Pre-Game Setup Workspace in either `scenario_match`
   * (immediately rendering a live `terrain_review` battlefield) or `standalone_map`
   * (immediately rendering sandbox terrain with `matchConfig == null` and `0` units).
   */
  open(
    mode: SetupLaunchMode = "scenario_match",
    opts?: { preserveExistingTerrainReview?: boolean }
  ): void {
    const state = this.store.getState();

    if (mode === "scenario_match") {
      this.launchMode = "scenario_match";
      this.setStandaloneOpenInternal(false);

      if (
        opts?.preserveExistingTerrainReview &&
        state.matchConfig &&
        state.scenarioState?.phase === "terrain_review"
      ) {
        this.syncFieldsFromStoreConfig();
        this.rootEl.classList.remove("hidden");
        this.render();
        return;
      }

      this.applyScenarioMatchToStore({ fitBoard: true, notifyLaunched: true });
      this.rootEl.classList.remove("hidden");
      this.render();
      return;
    }

    this.launchMode = "standalone_map";
    this.setStandaloneOpenInternal(true);
    this.applyStandaloneMapToStore({ fitBoard: true, notifyLaunched: true });
    this.rootEl.classList.remove("hidden");
    this.render();
  }

  /**
   * Closes the `🌍 Standalone Map` generator drawer while keeping generated
   * terrain on the sandbox table (`Ctrl+Z` undoable).
   */
  closeStandalone(opts?: { silent?: boolean }): void {
    if (!this.standaloneOpen) return;
    this.setStandaloneOpenInternal(false);
    if (!this.isOpen()) {
      this.rootEl.classList.add("hidden");
      this.rootEl.innerHTML = "";
    }
    if (!opts?.silent) {
      this.callbacks.onDoneStandalone?.();
    }
  }

  /**
   * Programmatically loads custom Trench Companion JSON into a force slot,
   * initializing per-unit `benched` state from `autoBenched` and syncing live
   * to `MatchState.rosters[side]` when in `terrain_review`.
   */
  loadCustomWarbandJson(side: Side, rawJson: string): boolean {
    const cleaned = rawJson.replace(/^\uFEFF/, "");
    this.customJsonBySide[side] = cleaned;
    if (side === "south") this.southForceKey = "custom_json";
    else this.northForceKey = "custom_json";
    this.poolCacheBySide[side] = null;
    this.rosterDrawerOpenOverride[side] = null;

    const res = this.resolveForceSelection(side);
    if ("error" in res) {
      this.clipboardStatusBySide[side] = { tone: "warn", text: res.error };
      if (this.isOpen()) this.render();
      return false;
    }
    const mw = res.allModels.length === 1 ? "model" : "models";
    this.clipboardStatusBySide[side] = {
      tone: "ok",
      text: `Loaded "${res.name}" • ${res.allModels.length} ${mw}`,
    };
    if (this.customEditorOpenSide === side) {
      this.customEditorOpenSide = null;
    }
    if (shouldAutoExpandRosterDrawer(res)) {
      this.rosterDrawerOpenOverride[side] = true;
    }
    this.syncRostersAndControllersToLiveTerrainReview();
    if (this.isOpen()) this.render();
    return true;
  }

  private enforceHuntForHeroesPool(pool: CachedSidePool): void {
    if (
      this.launchMode !== "scenario_match" ||
      this.scenarioId !== "hunt_for_heroes"
    ) {
      return;
    }
    const totalPoolDucats = pool.models.reduce((s, m) => s + m.ducats, 0);
    const hasDucatCap =
      typeof pool.exportedDucatRating === "number" &&
      pool.exportedDucatRating > 0 &&
      totalPoolDucats > pool.exportedDucatRating;
    const ducatLimit = hasDucatCap ? pool.exportedDucatRating! : null;
    const fieldStrengthLimit =
      pool.autoBenchedCount > 0 || pool.isCampaignRoster
        ? pool.exportedDucatRating && pool.exportedDucatRating <= 700
          ? 10
          : 12
        : null;
    const enforced = enforceHuntForHeroesMandatoryElites({
      models: pool.models.map((m) => ({
        index: m.index,
        profile: m.profile,
        ducats: m.ducats,
        glory: m.glory,
        benched: m.benched,
      })),
      ruleset: this.store.getRuleset(),
      factionId: pool.faction,
      ducatLimit,
      fieldStrengthLimit,
    });
    for (const m of pool.models) {
      if (typeof enforced.benchedByIndex[m.index] === "boolean") {
        m.benched = enforced.benchedByIndex[m.index];
      }
    }
  }

  private enforceHuntForHeroesAllSides(): void {
    if (
      this.launchMode !== "scenario_match" ||
      this.scenarioId !== "hunt_for_heroes"
    ) {
      return;
    }
    for (const side of ["south", "north"] as const) {
      const pool = this.ensureSidePool(side);
      if (!("error" in pool)) {
        this.enforceHuntForHeroesPool(pool);
      }
    }
  }

  toggleUnitBench(side: Side, index: number): void {
    const pool = this.ensureSidePool(side);
    if ("error" in pool) return;
    const entry = pool.models[index];
    if (!entry) return;
    if (
      this.launchMode === "scenario_match" &&
      this.scenarioId === "hunt_for_heroes" &&
      !entry.benched
    ) {
      const check = canDemoteHuntForHeroesUnit({
        models: pool.models.map((m) => ({
          index: m.index,
          profile: m.profile,
          benched: m.benched,
        })),
        index,
        ruleset: this.store.getRuleset(),
        factionId: pool.faction,
      });
      if (!check.allowed) {
        this.callbacks.onToast(
          check.reason ??
            "Scenario II requires fielding ELITE models ahead of non-ELITE troops.",
          "warn"
        );
        return;
      }
    }
    entry.benched = !entry.benched;
    this.rosterDrawerOpenOverride[side] = true;
    this.syncRostersAndControllersToLiveTerrainReview();
    if (this.isOpen()) this.render();
  }

  setAllUnitsActive(side: Side): void {
    const pool = this.ensureSidePool(side);
    if ("error" in pool) return;
    for (const entry of pool.models) {
      entry.benched = false;
    }
    this.rosterDrawerOpenOverride[side] = true;
    this.syncRostersAndControllersToLiveTerrainReview();
    if (this.isOpen()) this.render();
  }

  /**
   * Scenario VIII (*From Below*, pp. 15, 91): deterministically benches
   * lowest-cost non-LEADER/non-ELITE troops down to `Math.ceil(totalModels / 2)`.
   */
  benchHalfForce(side: Side): void {
    const pool = this.ensureSidePool(side);
    if ("error" in pool) return;
    const benchSet = selectHalfForceBenchIndices(
      pool.models,
      this.store.getRuleset(),
      pool.faction
    );
    for (const entry of pool.models) {
      entry.benched = benchSet.has(entry.index);
    }
    this.rosterDrawerOpenOverride[side] = true;
    this.syncRostersAndControllersToLiveTerrainReview();
    if (this.isOpen()) this.render();
  }

  restoreFullForce(side: Side): void {
    this.setAllUnitsActive(side);
  }

  resetAutoBench(side: Side): void {
    const pool = this.ensureSidePool(side);
    if ("error" in pool) return;
    for (const entry of pool.models) {
      entry.benched = entry.autoBenched;
    }
    this.enforceHuntForHeroesPool(pool);
    this.rosterDrawerOpenOverride[side] = true;
    this.syncRostersAndControllersToLiveTerrainReview();
    if (this.isOpen()) this.render();
  }

  getForceReserveSummary(side: Side): ReserveStatusSummary | null {
    const resolved = this.resolveForceSelection(side);
    if ("error" in resolved) return null;
    return resolved.reserveSummary;
  }

  /**
   * Transitions from live `terrain_review` into `deployment_rolloff`, ensuring
   * active rosters, controllers, and p. 32 asymmetric builder metadata are committed.
   */
  lockTerrainAndStartRollOff(): boolean {
    const state = this.store.getState();
    if (!state.matchConfig || state.scenarioState?.phase !== "terrain_review") {
      return false;
    }

    const southRes = this.resolveForceSelection("south");
    if ("error" in southRes || southRes.profiles.length === 0) {
      this.callbacks.onToast(
        "South Force must have at least 1 Active model to begin.",
        "error"
      );
      return false;
    }
    const northRes = this.resolveForceSelection("north");
    if ("error" in northRes || northRes.profiles.length === 0) {
      this.callbacks.onToast(
        "North Force must have at least 1 Active model to begin.",
        "error"
      );
      return false;
    }

    const editedManually =
      this.symmetry === "asymmetric" || this.hasManualTerrainEditSinceGen;
    const builderSide = this.terrainBuilderSide;

    this.isInternalStoreMutation = true;
    try {
      this.store.applyMatchStateMutation((draft) => {
        if (draft.matchConfig) {
          draft.matchConfig.controllers = {
            south: this.controllers.south,
            north: this.controllers.north,
          };
          draft.matchConfig.symmetry = this.symmetry;
          draft.matchConfig.terrainEditedManually = editedManually;
          draft.matchConfig.terrainBuilderSide = builderSide;
        }
        draft.rosters.south = {
          name: southRes.name,
          faction: southRes.faction,
          profiles: southRes.profiles.map((p) => structuredClone(p)),
        };
        draft.rosters.north = {
          name: northRes.name,
          faction: northRes.faction,
          profiles: northRes.profiles.map((p) => structuredClone(p)),
        };
        lockTerrainAndBeginDzRollOff(draft, {
          editedManually,
          builderSide,
        });
        draft.actionLog = [
          ...(draft.actionLog ?? []),
          {
            type: "lock_terrain",
            side: builderSide,
            editedManually,
          },
        ];
      });
    } finally {
      this.isInternalStoreMutation = false;
    }

    this.rootEl.classList.add("hidden");
    this.rootEl.innerHTML = "";
    return true;
  }

  private setStandaloneOpenInternal(open: boolean): void {
    if (this.standaloneOpen === open) return;
    this.standaloneOpen = open;
    this.callbacks.onStandaloneOpenChanged?.(open);
  }

  private handleStoreUpdate(): void {
    if (this.isInternalStoreMutation) return;

    const state = this.store.getState();
    const cfg = state.matchConfig;
    const sc = state.scenarioState;

    if (cfg && sc?.phase === "terrain_review") {
      if (this.standaloneOpen) {
        this.setStandaloneOpenInternal(false);
      }
      this.launchMode = "scenario_match";
      this.syncFieldsFromStoreConfig();

      const curSig = computeTerrainGeometrySignature(state.terrain);
      if (
        this.lastGeneratedTerrainSig &&
        curSig !== this.lastGeneratedTerrainSig
      ) {
        // User manually dragged/rotated non-objective terrain or spawned a prefab:
        // preserve their edits and reflect Asymmetric layout (p. 32 non-builder chooses DZ).
        this.hasManualTerrainEditSinceGen = true;
        this.symmetry = "asymmetric";
        if (
          cfg.symmetry !== "asymmetric" ||
          !cfg.terrainEditedManually ||
          cfg.terrainBuilderSide !== this.terrainBuilderSide
        ) {
          this.isInternalStoreMutation = true;
          try {
            this.store.applyMatchStateMutation((draft) => {
              if (draft.matchConfig) {
                draft.matchConfig.symmetry = "asymmetric";
                draft.matchConfig.terrainEditedManually = true;
                draft.matchConfig.terrainBuilderSide = this.terrainBuilderSide;
              }
            });
          } finally {
            this.isInternalStoreMutation = false;
          }
          this.lastSyncedConfigKey = this.buildConfigKeyFromStore();
        }
      }

      this.rootEl.classList.remove("hidden");
      this.render();
      return;
    }

    if (cfg && sc && sc.phase !== "terrain_review") {
      // Transitioned past terrain_review (e.g. deployment_rolloff, bench, instant clash)
      if (this.standaloneOpen) {
        this.setStandaloneOpenInternal(false);
      }
      this.lastSyncedConfigKey = "";
      this.lastGeneratedTerrainSig = "";
      this.hasManualTerrainEditSinceGen = false;
      this.rootEl.classList.add("hidden");
      this.rootEl.innerHTML = "";
      return;
    }

    // matchConfig == null (Sandbox / Standalone Map / Clear Table)
    if (this.standaloneOpen) {
      if (state.terrain.length === 0 && Object.keys(state.units).length === 0) {
        // Table was cleared while Standalone Map was open -> return cleanly to Blank Sandbox
        this.setStandaloneOpenInternal(false);
        this.rootEl.classList.add("hidden");
        this.rootEl.innerHTML = "";
        return;
      }
      this.rootEl.classList.remove("hidden");
      this.render();
      return;
    }

    this.lastSyncedConfigKey = "";
    this.lastGeneratedTerrainSig = "";
    this.hasManualTerrainEditSinceGen = false;
    this.rootEl.classList.add("hidden");
    this.rootEl.innerHTML = "";
  }

  private buildConfigKeyFromStore(): string {
    const state = this.store.getState();
    const cfg = state.matchConfig;
    if (!cfg) return "";
    return `${cfg.scenarioId}|${cfg.seed}|${cfg.archetype}|${cfg.symmetry}|${state.board.width}x${state.board.height}`;
  }

  private syncFieldsFromStoreConfig(): void {
    const state = this.store.getState();
    const cfg = state.matchConfig;
    if (!cfg) return;

    const key = this.buildConfigKeyFromStore();
    if (key !== this.lastSyncedConfigKey) {
      this.scenarioId = cfg.scenarioId;
      this.archetype = cfg.archetype;
      this.symmetry = cfg.symmetry;
      this.seedInput = String(cfg.seed);
      this.boardSize = state.board.width >= 44 ? 48 : 36;
      this.terrainBuilderSide = cfg.terrainBuilderSide ?? "south";
      this.hasManualTerrainEditSinceGen = Boolean(cfg.terrainEditedManually);
      this.lastGeneratedTerrainSig = computeTerrainGeometrySignature(
        state.terrain
      );
      this.lastSyncedConfigKey = key;
      this.enforceHuntForHeroesAllSides();
    }
    if (cfg.controllers) {
      this.controllers = {
        south: cfg.controllers.south,
        north: cfg.controllers.north,
      };
    }
  }

  private buildForceOptions(side: Side): ForceChoiceOption[] {
    const opts: ForceChoiceOption[] = [];

    for (const preset of STARTER_WARBAND_PRESETS_V1_1) {
      opts.push({
        key: `preset:${preset.id}`,
        kind: "preset",
        label: `★ ${preset.name}`,
        presetId: preset.id,
      });
    }

    const curRoster = this.store.getState().rosters[side];
    const selectedKey =
      side === "south" ? this.southForceKey : this.northForceKey;
    if (curRoster.profiles.length > 0 && selectedKey === "board") {
      opts.push({
        key: "board",
        kind: "board",
        label: `Current ${side === "south" ? "South" : "North"} Roster (${
          curRoster.name
        } — ${curRoster.profiles.length})`,
      });
    }

    for (const [pathKey, rawJson] of Object.entries(WARBAND_FIXTURE_RAW_MAP)) {
      if (typeof rawJson !== "string") continue;
      const fileName = pathKey.split("/").pop() ?? pathKey;
      let label = `Fixture: ${fileName}`;
      try {
        const parsed = JSON.parse(rawJson.replace(/^\uFEFF/, "").trim()) as Record<
          string,
          unknown
        >;
        if (typeof parsed["warband-name"] === "string") {
          label = `Fixture: ${parsed["warband-name"]}`;
        }
      } catch {
        // fallback filename
      }
      opts.push({
        key: `fixture:${fileName}`,
        kind: "fixture",
        label,
        rawJson,
      });
    }

    let customLabel = "📥 Custom Warband .json...";
    if (this.customJsonBySide[side].trim()) {
      const cached = this.poolCacheBySide[side];
      if (cached && cached.sourceSignature.startsWith("custom_json:")) {
        customLabel = `Imported: ${cached.name}`;
      } else {
        try {
          const parsed = JSON.parse(
            this.customJsonBySide[side].replace(/^\uFEFF/, "").trim()
          ) as Record<string, unknown>;
          if (typeof parsed["warband-name"] === "string" && parsed["warband-name"].trim()) {
            customLabel = `Imported: ${parsed["warband-name"].trim()}`;
          }
        } catch {
          customLabel = "Imported: Custom JSON";
        }
      }
    }

    opts.push({
      key: "custom_json",
      kind: "custom_json",
      label: customLabel,
    });

    return opts;
  }

  private buildJsonSidePool(
    rawJsonText: string,
    side: Side,
    sourceSignature: string
  ): CachedSidePool | { error: string } {
    const ruleset = this.store.getRuleset();
    const cleaned = rawJsonText.replace(/^\uFEFF/, "").trim();
    if (!cleaned) {
      return { error: "Paste or load a Trench Companion .json warband first." };
    }
    const parsed = parseTrenchCompanionWarband(cleaned, ruleset, []);
    if (!parsed.ok) {
      return { error: parsed.error };
    }

    const wb = parsed.warband;
    if (wb.models.length === 0) {
      return { error: "Imported warband contains 0 models." };
    }

    const models: ForceSlotModelEntry[] = wb.models.map((m, idx) => {
      const initialMarkers = extractInitialKeywordMarkers(
        m.loadout.keywords,
        ruleset
      );
      void initialMarkers;
      const profile: UnitProfile = {
        id: `imp_${side}_${idx + 1}_${Math.random().toString(36).slice(2, 6)}`,
        code: m.code,
        name: m.customName,
        unitType: m.modelName,
        unitTypeLabel: m.modelName,
        ...(m.modelId ? { modelId: m.modelId } : {}),
        ...(wb.inferredFactionId ? { factionId: wb.inferredFactionId } : {}),
        side,
        base: structuredClone(m.base),
        silhouetteHeight: m.silhouetteHeight,
        move: m.move,
        fly: m.fly,
        keywords: [...m.keywords],
        auras: m.auras.map((a) => ({ ...a })),
        stats: structuredClone(m.stats),
        rangedDice: m.stats.rangedDice,
        meleeDice: m.stats.meleeDice,
        armour: m.stats.armour,
        ducats: m.stats.costDucats,
        glory: m.stats.costGlory,
        loadout: structuredClone(m.loadout),
        ...(m.fireteamId ? { fireteamId: m.fireteamId } : {}),
        ...(m.fireteamKind ? { fireteamKind: m.fireteamKind } : {}),
      };
      return {
        index: idx,
        profile,
        code: m.code,
        customName: m.customName,
        archetype: m.modelName,
        ducats: m.stats.costDucats ?? 0,
        glory: m.stats.costGlory ?? 0,
        autoBenched: m.autoBenched,
        benched: m.autoBenched,
        unscriptedNotices: m.unscriptedNotices,
      };
    });

    // Resolve mutual `fireteamPartnerId` pointers across imported profiles
    for (let i = 0; i < wb.models.length; i += 1) {
      const partnerIdx = wb.models[i].fireteamPartnerIndex;
      if (
        typeof partnerIdx === "number" &&
        models[i] &&
        models[partnerIdx] &&
        partnerIdx !== i
      ) {
        models[i].profile.fireteamPartnerId = models[partnerIdx].profile.id;
      }
    }

    const hasExportedRating = wb.ducatRating > 0 || wb.gloryRating > 0;
    return {
      sourceSignature,
      name: wb.warbandName,
      faction: wb.inferredFactionId,
      isCampaignRoster: wb.isCampaignRoster,
      ...(hasExportedRating
        ? {
            exportedDucatRating: wb.ducatRating,
            exportedGloryRating: wb.gloryRating,
          }
        : {}),
      reserveResolution: wb.reserveResolution,
      autoBenchedCount: wb.autoBenchedCount,
      models,
    };
  }

  private ensureSidePool(side: Side): CachedSidePool | { error: string } {
    const ruleset = this.store.getRuleset();
    const key = side === "south" ? this.southForceKey : this.northForceKey;
    const cached = this.poolCacheBySide[side];

    if (key.startsWith("preset:")) {
      const presetId = key.slice("preset:".length);
      const sig = `preset:${side}:${presetId}`;
      if (cached && cached.sourceSignature === sig) {
        return cached;
      }
      const built = instantiateStarterWarbandPreset(ruleset, presetId, side);
      const models: ForceSlotModelEntry[] = built.profiles.map((p, idx) => ({
        index: idx,
        profile: p,
        code: p.code,
        customName: p.name,
        archetype: p.unitTypeLabel ?? p.unitType ?? p.name,
        ducats: p.stats?.costDucats ?? p.ducats ?? 0,
        glory: p.stats?.costGlory ?? p.glory ?? 0,
        autoBenched: false,
        benched: false,
        unscriptedNotices: [],
      }));
      const next: CachedSidePool = {
        sourceSignature: sig,
        name: built.name,
        faction: built.faction,
        isCampaignRoster: false,
        autoBenchedCount: 0,
        models,
      };
      this.poolCacheBySide[side] = next;
      this.enforceHuntForHeroesPool(next);
      return next;
    }

    if (key === "board") {
      const cur = this.store.getState().rosters[side];
      if (cur.profiles.length === 0) {
        this.poolCacheBySide[side] = null;
        return { error: `No units currently in ${side} roster.` };
      }
      const sig = `board:${side}:${cur.name}:${cur.profiles
        .map((p) => p.id)
        .join(",")}`;
      if (cached && cached.sourceSignature === sig) {
        return cached;
      }
      const profiles = cur.profiles.map((p) => ({
        ...structuredClone(p),
        side,
      }));
      const totalExportedDucats = profiles.reduce(
        (sum, p) => sum + (p.stats?.costDucats ?? p.ducats ?? 0),
        0
      );
      const totalExportedGlory = profiles.reduce(
        (sum, p) => sum + (p.stats?.costGlory ?? p.glory ?? 0),
        0
      );
      const isBoardCampaign =
        totalExportedDucats > 800 ||
        totalExportedGlory > 6 ||
        profiles.some(
          (p) =>
            (p.loadout?.advancements?.length ?? 0) > 0 ||
            (p.loadout?.injuries?.length ?? 0) > 0
        );
      const models: ForceSlotModelEntry[] = profiles.map((p, idx) => ({
        index: idx,
        profile: p,
        code: p.code,
        customName: p.name,
        archetype: p.unitTypeLabel ?? p.unitType ?? p.name,
        ducats: p.stats?.costDucats ?? p.ducats ?? 0,
        glory: p.stats?.costGlory ?? p.glory ?? 0,
        autoBenched: false,
        benched: false,
        unscriptedNotices: classifyUnitUnscriptedNotices({
          loadout: p.loadout,
          factionId: p.factionId ?? cur.faction,
        }),
      }));
      const next: CachedSidePool = {
        sourceSignature: sig,
        name: cur.name,
        faction: cur.faction,
        isCampaignRoster: isBoardCampaign,
        autoBenchedCount: 0,
        models,
      };
      this.poolCacheBySide[side] = next;
      this.enforceHuntForHeroesPool(next);
      return next;
    }

    if (key.startsWith("fixture:")) {
      const sig = `fixture:${side}:${key}`;
      if (cached && cached.sourceSignature === sig) {
        return cached;
      }
      const opts = this.buildForceOptions(side);
      const match = opts.find((o) => o.key === key);
      if (!match?.rawJson) {
        this.poolCacheBySide[side] = null;
        return { error: "Fixture file not found." };
      }
      const built = this.buildJsonSidePool(match.rawJson, side, sig);
      if ("error" in built) {
        this.poolCacheBySide[side] = null;
        return built;
      }
      this.poolCacheBySide[side] = built;
      this.enforceHuntForHeroesPool(built);
      return built;
    }

    const rawJson = this.customJsonBySide[side];
    const sig = `custom_json:${side}:${rawJson}`;
    if (cached && cached.sourceSignature === sig) {
      return cached;
    }
    const built = this.buildJsonSidePool(rawJson, side, sig);
    if ("error" in built) {
      this.poolCacheBySide[side] = null;
      return built;
    }
    this.poolCacheBySide[side] = built;
    this.enforceHuntForHeroesPool(built);
    return built;
  }

  private resolveForceSelection(
    side: Side
  ): ResolvedForceRoster | { error: string } {
    const ruleset = this.store.getRuleset();
    const pool = this.ensureSidePool(side);
    if ("error" in pool) {
      return pool;
    }

    const activeEntries = pool.models.filter((m) => !m.benched);
    const profiles = activeEntries.map((m) => m.profile);
    const reserveSummary = computeReserveStatusSummary({
      models: pool.models,
      exportedDucatRating: pool.exportedDucatRating,
      exportedGloryRating: pool.exportedGloryRating,
      reserveResolution: pool.reserveResolution,
    });

    const unscriptedUnitSummaries = activeEntries
      .filter((m) => m.unscriptedNotices.length > 0)
      .map((m) => ({
        code: m.code,
        name: m.customName,
        notices: m.unscriptedNotices,
      }));
    const unscriptedNoticeCount = unscriptedUnitSummaries.reduce(
      (sum, u) => sum + u.notices.length,
      0
    );

    if (pool.isCampaignRoster) {
      const ratingD = pool.exportedDucatRating ?? reserveSummary.fieldedDucats;
      const ratingG = pool.exportedGloryRating ?? reserveSummary.fieldedGlory;
      return {
        name: pool.name,
        faction: pool.faction,
        profiles,
        allModels: pool.models,
        reserveSummary,
        reserveResolution: pool.reserveResolution,
        summaryText: `${reserveSummary.fieldedDucats}D • ${reserveSummary.fieldedGlory}☼ • ${reserveSummary.activeCount} Active${
          reserveSummary.benchedCount > 0
            ? ` • ${reserveSummary.benchedCount} Bench`
            : ""
        }`,
        isLegalV11: reserveSummary.activeCount > 0,
        isCampaignRoster: true,
        campaignDucatRating: ratingD,
        campaignGloryRating: ratingG,
        violations:
          reserveSummary.activeCount === 0
            ? ["Select at least 1 Active model."]
            : [],
        unscriptedNoticeCount,
        unscriptedUnitSummaries,
      };
    }

    const rep =
      pool.faction && profiles.length > 0
        ? validateWarbandRoster({
            ruleset,
            factionId: pool.faction,
            profiles,
          })
        : null;
    const violations =
      profiles.length === 0
        ? ["Select at least 1 Active model."]
        : rep
        ? [
            ...rep.rosterViolations,
            ...rep.unitReports.flatMap((u) =>
              u.violations.map((v) => `[${u.code}] ${v}`)
            ),
          ]
        : [];
    const benchSuffix =
      reserveSummary.benchedCount > 0
        ? ` • ${reserveSummary.benchedCount} Bench`
        : "";

    return {
      name: pool.name,
      faction: pool.faction,
      profiles,
      allModels: pool.models,
      reserveSummary,
      reserveResolution: pool.reserveResolution,
      summaryText: rep
        ? `${rep.totalDucats}D • ${rep.totalGlory}☼ • ${profiles.length} models${benchSuffix}`
        : `${reserveSummary.fieldedDucats}D • ${reserveSummary.fieldedGlory}☼ • ${profiles.length} models${benchSuffix}`,
      isLegalV11: profiles.length > 0 && (rep ? rep.valid : true),
      violations,
      unscriptedNoticeCount,
      unscriptedUnitSummaries,
    };
  }

  private recomputePreview(): GeneratedBattlefieldResult {
    const ruleset = this.store.getRuleset();
    const descriptor =
      this.launchMode === "scenario_match"
        ? getScenarioDescriptor(this.scenarioId)
        : null;
    if (
      descriptor &&
      descriptor.allowedArchetypes.length > 0 &&
      !descriptor.allowedArchetypes.includes(this.archetype)
    ) {
      this.archetype = descriptor.defaultArchetype;
    }
    const anchor =
      this.launchMode === "scenario_match"
        ? descriptor?.anchorObjectives ?? false
        : this.anchorObjectivesInSandbox;
    const scenarioLayout =
      this.launchMode === "scenario_match"
        ? descriptor?.mapLayout
        : "claim_no_mans_land";
    const numericSeed = hashSeedInput(this.seedInput);
    const sig = `${this.launchMode}|${this.scenarioId}|${scenarioLayout ?? "default"}|${this.boardSize}|${this.archetype}|${this.symmetry}|${numericSeed}|${anchor}`;
    if (this.lastGeneratedPreview && this.lastAuditSignature === sig) {
      return this.lastGeneratedPreview;
    }
    const generated = generateVerifiedBattlefield({
      board: { width: this.boardSize, height: this.boardSize },
      archetype: this.archetype,
      symmetry: this.symmetry,
      seed: numericSeed,
      ...(scenarioLayout ? { scenarioLayout } : {}),
      anchorClaimNoMansLandObjectives: anchor,
      ruleset,
    });
    this.lastGeneratedPreview = generated;
    this.lastAuditSignature = sig;
    return generated;
  }

  private applyStandaloneMapToStore(opts?: {
    fitBoard?: boolean;
    notifyLaunched?: boolean;
  }): void {
    const gen = this.recomputePreview();
    this.isInternalStoreMutation = true;
    try {
      this.store.clearCanvasPickMode();
      this.store.clearCombatTargeting();
      this.store.applyMatchStateMutation((draft) => {
        draft.board = { width: gen.board.width, height: gen.board.height };
        draft.terrain = structuredClone(gen.terrain);
        draft.deploymentZones = structuredClone(gen.deploymentZones);
        draft.scenarioMarkers = structuredClone(gen.scenarioMarkers);
        draft.matchConfig = null;
        draft.scenarioState = null;
        draft.activeActivation = null;
        draft.units = {};
        draft.combatLog = [];
      });
    } finally {
      this.isInternalStoreMutation = false;
    }

    this.hasManualTerrainEditSinceGen = false;
    this.lastGeneratedTerrainSig = computeTerrainGeometrySignature(
      this.store.getState().terrain
    );
    this.lastSyncedConfigKey = "";

    if (opts?.notifyLaunched) {
      this.callbacks.onMatchOrMapApplied?.();
    }
    if (opts?.fitBoard) {
      this.callbacks.onFitBoard();
    }
  }

  private applyScenarioMatchToStore(opts?: {
    fitBoard?: boolean;
    notifyLaunched?: boolean;
  }): void {
    const gen = this.recomputePreview();
    const ruleset = this.store.getRuleset();
    const descriptor = getScenarioDescriptor(this.scenarioId);

    const southRes = this.resolveForceSelection("south");
    const northRes = this.resolveForceSelection("north");

    const fallbackSouth =
      "error" in southRes
        ? instantiateStarterWarbandPreset(ruleset, "new_antioch_800", "south")
        : {
            name: southRes.name,
            faction: southRes.faction,
            profiles: southRes.profiles,
          };
    const fallbackNorth =
      "error" in northRes
        ? instantiateStarterWarbandPreset(ruleset, "court_pride_800", "north")
        : {
            name: northRes.name,
            faction: northRes.faction,
            profiles: northRes.profiles,
          };

    this.isInternalStoreMutation = true;
    try {
      this.store.clearCanvasPickMode();
      this.store.clearCombatTargeting();
      this.store.applyMatchStateMutation((draft) => {
        initializeScenarioMatch(draft, ruleset, descriptor, {
          board: { width: gen.board.width, height: gen.board.height },
          matchConfig: {
            scenarioId: descriptor.id,
            scenarioName: descriptor.name,
            seed: gen.seed,
            archetype: gen.archetype,
            symmetry: gen.symmetry,
            controllers: {
              south: this.controllers.south,
              north: this.controllers.north,
            },
            terrainEditedManually: false,
            terrainBuilderSide: this.terrainBuilderSide,
          },
          terrain: gen.terrain,
          deploymentZones: gen.deploymentZones,
          scenarioMarkers: gen.scenarioMarkers,
          southRoster: {
            name: fallbackSouth.name,
            faction: fallbackSouth.faction,
            profiles: fallbackSouth.profiles.map((p) => structuredClone(p)),
          },
          northRoster: {
            name: fallbackNorth.name,
            faction: fallbackNorth.faction,
            profiles: fallbackNorth.profiles.map((p) => structuredClone(p)),
          },
          startInTerrainReview: true,
        });
        draft.combatLog = [];
      });
    } finally {
      this.isInternalStoreMutation = false;
    }

    this.hasManualTerrainEditSinceGen = false;
    this.lastGeneratedTerrainSig = computeTerrainGeometrySignature(
      this.store.getState().terrain
    );
    this.lastSyncedConfigKey = this.buildConfigKeyFromStore();

    if (opts?.notifyLaunched) {
      this.callbacks.onMatchOrMapApplied?.();
    }
    if (opts?.fitBoard) {
      this.callbacks.onFitBoard();
    }
  }

  private regenerateCurrentBoard(opts?: { fitBoard?: boolean }): void {
    this.lastAuditSignature = "";
    if (this.launchMode === "standalone_map") {
      this.applyStandaloneMapToStore({ fitBoard: opts?.fitBoard });
    } else {
      this.applyScenarioMatchToStore({ fitBoard: opts?.fitBoard });
    }
  }

  private syncRostersAndControllersToLiveTerrainReview(): void {
    const state = this.store.getState();
    if (!state.matchConfig || state.scenarioState?.phase !== "terrain_review") {
      return;
    }
    const southRes = this.resolveForceSelection("south");
    const northRes = this.resolveForceSelection("north");

    this.isInternalStoreMutation = true;
    try {
      this.store.applyMatchStateMutation((draft) => {
        if (draft.matchConfig) {
          draft.matchConfig.controllers = {
            south: this.controllers.south,
            north: this.controllers.north,
          };
          draft.matchConfig.terrainBuilderSide = this.terrainBuilderSide;
        }
        if (!("error" in southRes)) {
          draft.rosters.south = {
            name: southRes.name,
            faction: southRes.faction,
            profiles: southRes.profiles.map((p) => structuredClone(p)),
          };
        }
        if (!("error" in northRes)) {
          draft.rosters.north = {
            name: northRes.name,
            faction: northRes.faction,
            profiles: northRes.profiles.map((p) => structuredClone(p)),
          };
        }
      });
    } finally {
      this.isInternalStoreMutation = false;
    }
  }

  private renderForceCard(side: Side): string {
    const dzBadge = side === "south" ? "▼ SOUTH DZ" : "▲ NORTH DZ";
    const dzEdgeHint = side === "south" ? "Bottom Edge" : "Top Edge";
    const selectedKey =
      side === "south" ? this.southForceKey : this.northForceKey;
    const opts = this.buildForceOptions(side);
    const resolved = this.resolveForceSelection(side);
    const clipStatus = this.clipboardStatusBySide[side];
    const showCustom =
      this.customEditorOpenSide === side ||
      (selectedKey === "custom_json" && !this.customJsonBySide[side].trim());

    let statusHtml = "";
    if ("error" in resolved) {
      statusHtml = `<div class="msm-force-status status-err">⚠ ${escapeHtml(
        resolved.error
      )}</div>`;
    } else {
      const rs = resolved.reserveSummary;
      const legalBadge = resolved.isCampaignRoster
        ? `<span class="msm-legal-pill campaign" title="Campaign Warband Roster (preserves exported campaign stats &amp; bypasses 800D/6G one-off caps)">★ Campaign • ${
            resolved.campaignDucatRating ?? 0
          }D/${resolved.campaignGloryRating ?? 0}G</span>`
        : resolved.isLegalV11
        ? `<span class="msm-legal-pill ok">✓ v1.1 Legal</span>`
        : `<span class="msm-legal-pill warn" title="${escapeHtml(
            resolved.violations.join(" | ")
          )}">⚠ ${resolved.violations.length} Note${
            resolved.violations.length === 1 ? "" : "s"
          }</span>`;

      const ratingCompareHtml =
        rs.exportedDucatRating !== undefined
          ? `<span class="msm-rating-compare">Rating: <strong>${rs.exportedDucatRating}D / ${
              rs.exportedGloryRating ?? 0
            }G</strong></span>`
          : "";

      const reserveStatusHtml = rs.statusText
        ? `<div class="msm-reserve-status tone-${rs.tone}" data-pgs-reserve-status="${side}">${escapeHtml(
            rs.statusText
          )}</div>`
        : "";

      const quickLinksHtml =
        rs.benchedCount > 0 || rs.hasAutoBench
          ? `
            <div class="msm-bench-quick-links">
              <button
                type="button"
                class="msm-bench-link"
                data-pgs-bench-action="${side}:all_active"
                ${rs.benchedCount === 0 ? "disabled" : ""}
              >All Active</button>
              ${
                rs.hasAutoBench
                  ? `<button
                      type="button"
                      class="msm-bench-link"
                      data-pgs-bench-action="${side}:reset_auto"
                      ${rs.matchesAutoBench ? "disabled" : ""}
                    >Reset Auto-Bench</button>`
                  : ""
              }
            </div>
          `
          : "";

      const isHuntScenario =
        this.launchMode === "scenario_match" &&
        this.scenarioId === "hunt_for_heroes";
      const unitChipsHtml = resolved.allModels
        .map((m) => {
          const sameName =
            m.customName.trim().toLowerCase() ===
            m.archetype.trim().toLowerCase();
          const labelText = sameName
            ? m.archetype
            : `${m.customName} / ${m.archetype}`;
          const costText =
            m.ducats > 0 && m.glory > 0
              ? `${m.ducats}D +${m.glory}G`
              : m.glory > 0
              ? `${m.glory}G`
              : `${m.ducats}D`;
          const demoteCheck =
            isHuntScenario && !m.benched
              ? canDemoteHuntForHeroesUnit({
                  models: resolved.allModels.map((x) => ({
                    index: x.index,
                    profile: x.profile,
                    benched: x.benched,
                  })),
                  index: m.index,
                  ruleset: this.store.getRuleset(),
                  factionId: resolved.faction,
                })
              : { allowed: true, reason: null };
          const eliteLocked = !demoteCheck.allowed;
          const stateLabel = m.benched
            ? "BENCH (click to field)"
            : eliteLocked
            ? "ACTIVE — ELITE locked (Rulebook p. 80)"
            : "ACTIVE (click to bench)";
          const noticeTag =
            m.unscriptedNotices.length > 0
              ? ` <span class="pgs-chip-warn" title="${escapeHtml(
                  m.unscriptedNotices.map((n) => n.label).join(", ")
                )}">⚠ v0.1</span>`
              : "";
          const tip = `[${m.code}] ${labelText} • ${costText} — ${stateLabel}`;
          return `
            <button
              type="button"
              class="roster-unit-chip ${m.benched ? "is-bench" : "is-active"}${
            eliteLocked ? " is-elite-locked" : ""
          }"
              data-pgs-unit-chip="${side}:${m.index}"
              aria-pressed="${m.benched ? "false" : "true"}"
              title="${escapeHtml(tip)}"
              ${eliteLocked ? "disabled" : ""}
            >
              <span class="ruc-code">${escapeHtml(m.code)}</span>
              <span class="ruc-label">${escapeHtml(labelText)}</span>
              <span class="ruc-cost">• ${escapeHtml(costText)}</span>${noticeTag}
              ${
                m.benched
                  ? `<span class="ruc-bench-tag">BENCH</span>`
                  : eliteLocked
                  ? `<span class="ruc-bench-tag">🔒 ELITE</span>`
                  : ""
              }
            </button>
          `;
        })
        .join("");

      const autoExpand = shouldAutoExpandRosterDrawer(resolved);
      const isDrawerOpen =
        this.rosterDrawerOpenOverride[side] !== null
          ? Boolean(this.rosterDrawerOpenOverride[side])
          : autoExpand;

      const ftValidation = validateSideFireteamPairings(
        resolved.profiles,
        this.store.getRuleset().catalog,
        resolved.faction
      );
      const ftBudget = ftValidation.budget;
      const fireteamLinkerHtml =
        ftBudget.totalMaxPairs > 0
          ? (() => {
              const pairedIds = new Set<string>();
              for (const pair of ftValidation.pairs) {
                pairedIds.add(pair.unitAId);
                pairedIds.add(pair.unitBId);
              }
              const unpairedProfiles = resolved.profiles.filter(
                (p) => !pairedIds.has(p.id)
              );
              const existingPairsHtml =
                ftValidation.pairs.length > 0
                  ? ftValidation.pairs
                      .map((pair) => {
                        const pA = resolved.profiles.find(
                          (p) => p.id === pair.unitAId
                        );
                        const pB = resolved.profiles.find(
                          (p) => p.id === pair.unitBId
                        );
                        const tag =
                          formatFireteamShortTag(pair.fireteamId, pair.kind) ??
                          "FT";
                        const costNote =
                          pair.extraDucats > 0
                            ? ` (+${pair.extraDucats}D)`
                            : pair.extraGlory > 0
                            ? ` (+${pair.extraGlory}G)`
                            : "";
                        return `
                          <div class="pgs-ft-pair-row" data-pgs-ft-pair="${escapeHtml(
                            pair.fireteamId
                          )}" data-ft-unit-a="${escapeHtml(
                            pair.unitAId
                          )}" data-ft-unit-b="${escapeHtml(
                            pair.unitBId
                          )}" tabindex="0">
                            <span class="pgs-ft-tag">🔗 ${escapeHtml(tag)}</span>
                            <span class="pgs-ft-members">[${escapeHtml(
                              pA?.code ?? "?"
                            )}] + [${escapeHtml(pB?.code ?? "?")}]</span>
                            <span class="pgs-ft-kind">${escapeHtml(
                              formatFireteamPairKindLabel(
                                pair.kind,
                                resolved.faction
                              )
                            )}${escapeHtml(costNote)}</span>
                            <button
                              type="button"
                              class="mini-btn pgs-ft-unpair-btn"
                              data-pgs-ft-unpair="${side}:${escapeHtml(
                                pair.fireteamId
                              )}"
                              title="Unpair this Fireteam"
                            >✕</button>
                          </div>
                        `;
                      })
                      .join("")
                  : `<div class="rs-micro-hint">No Fireteams linked yet — pair eligible models below.</div>`;

              const canAddMore =
                ftValidation.pairs.length < ftBudget.totalMaxPairs &&
                unpairedProfiles.length >= 2;
              const optsHtml = unpairedProfiles
                .map(
                  (p) =>
                    `<option value="${escapeHtml(p.id)}">[${escapeHtml(
                      p.code
                    )}] ${escapeHtml(p.name)}</option>`
                )
                .join("");

              return `
                <div class="pgs-ft-linker" data-pgs-ft-linker="${side}">
                  <div class="pgs-ft-head">
                    <span>🔗 Fireteams (${ftValidation.pairs.length}/${ftBudget.totalMaxPairs})</span>
                  </div>
                  ${existingPairsHtml}
                  ${
                    canAddMore
                      ? `
                        <div class="pgs-ft-add-row">
                          <select class="field-input compact-select" data-pgs-ft-sel-a="${side}">
                            ${optsHtml}
                          </select>
                          <select class="field-input compact-select" data-pgs-ft-sel-b="${side}">
                            ${optsHtml}
                          </select>
                          <button
                            type="button"
                            class="mini-btn brass-btn"
                            data-pgs-ft-add="${side}"
                            title="Link selected models into a Fireteam"
                          >+ Pair</button>
                        </div>
                      `
                      : ""
                  }
                </div>
              `;
            })()
          : "";

      const drawerSummaryLabel = `Roster & Reserves (${rs.activeCount} Active • ${rs.benchedCount} Bench)`;

      const rosterDrawerHtml = `
        <details class="pgs-roster-details" data-pgs-roster-details="${side}" ${
          isDrawerOpen ? "open" : ""
        }>
          <summary class="pgs-roster-summary">
            <span>${escapeHtml(drawerSummaryLabel)}</span>
            ${
              resolved.isCampaignRoster
                ? `<span class="pgs-campaign-tag">📋 Campaign</span>`
                : ""
            }
          </summary>
          <div class="msm-roster-strip pgs-roster-strip" data-pgs-roster-strip="${side}">
            <div class="msm-roster-summary-bar" data-pgs-fielded-summary="${side}">
              <span>Fielded: <strong>${rs.fieldedDucats}D / ${rs.fieldedGlory}G</strong> (${rs.activeCount} Active • ${rs.benchedCount} Bench)</span>
              ${ratingCompareHtml}
            </div>
            ${reserveStatusHtml}
            ${quickLinksHtml}
            <div class="msm-roster-chips pgs-roster-chips">${unitChipsHtml}</div>
          </div>
        </details>
        ${fireteamLinkerHtml}
      `;

      let unscriptedHtml = "";
      if (resolved.unscriptedNoticeCount > 0) {
        const uniqueQuips = [
          ...new Set(
            resolved.unscriptedUnitSummaries.flatMap((u) =>
              u.notices.map((n) => n.quip)
            )
          ),
        ];
        const unitRows = resolved.unscriptedUnitSummaries
          .map(
            (u) =>
              `<div class="msm-unscripted-unit"><strong>[${escapeHtml(
                u.code
              )}] ${escapeHtml(u.name)}:</strong> ${u.notices
                .map((n) => escapeHtml(n.label))
                .join(", ")}</div>`
          )
          .join("");
        const quipRows = uniqueQuips
          .map((q) => `<div class="unscripted-quip">“${escapeHtml(q)}”</div>`)
          .join("");
        unscriptedHtml = `
          <details class="msm-unscripted-details">
            <summary class="msm-unscripted-summary">
              <span class="unscripted-pill">⚠ v0.1</span>
              <span>${resolved.unscriptedNoticeCount} unscripted skill${
          resolved.unscriptedNoticeCount === 1 ? "/rule" : "s/rules"
        } — base stats active</span>
            </summary>
            <div class="msm-unscripted-body">
              <div class="unscripted-base-banner">${escapeHtml(
                UNSCRIPTED_BASE_BANNER
              )}</div>
              ${quipRows}
              <div class="msm-unscripted-list">${unitRows}</div>
            </div>
          </details>
        `;
      }

      const scenarioIIWarnHtml =
        this.launchMode === "scenario_match" &&
        this.scenarioId === "hunt_for_heroes"
          ? (() => {
              const warn = checkHuntForHeroesEliteRosterWarning({
                models: resolved.allModels.map((m) => ({
                  profile: m.profile,
                  benched: m.benched,
                })),
                ruleset: this.store.getRuleset(),
                factionId: resolved.faction,
              });
              if (warn.warn && warn.message) {
                return `<div class="pgs-elite-warning-badge" data-pgs-elite-warning="${side}" title="Benched ELITE model(s): ${escapeHtml(
                  warn.benchedEliteCodes.join(", ")
                )}">${escapeHtml(warn.message)}</div>`;
              }
              const eliteCount = resolved.allModels.filter((m) =>
                resolveEffectiveUnitKeywords(
                  undefined,
                  this.store.getRuleset().catalog,
                  m.profile.factionId ?? resolved.faction ?? null,
                  m.profile
                ).has("ELITE")
              ).length;
              return eliteCount > 0
                ? `<div class="pgs-elite-ok-badge" data-pgs-elite-ok="${side}">✓ All eligible ELITEs fielded (Rulebook p. 80)</div>`
                : "";
            })()
          : "";

      const scenarioVIIIHalfForceHtml =
        this.launchMode === "scenario_match" &&
        this.scenarioId === "from_below"
          ? (() => {
              const totalCount = resolved.allModels.length;
              const activeCount = resolved.profiles.length;
              const halfTarget = computeHalfForceTargetCount(totalCount);
              const isHalvedOrSmall = activeCount <= halfTarget;
              return `
                <div class="pgs-half-force-bar" data-pgs-half-force="${side}" title="Scenario VIII (Rulebook pp. 15, 91): Halve either your Ducat budget or your Warband model count (rounding up). Pre-halved lists are never hard-locked.">
                  <span class="pgs-half-force-status ${
                    isHalvedOrSmall ? "is-halved" : ""
                  }">🧪 Half-Force: <strong>${activeCount}/${totalCount}</strong> active (⌈${totalCount}/2⌉ = ${halfTarget} or ½ Ducats)</span>
                  <div class="pgs-half-force-btns">
                    <button type="button" class="mini-btn brass-btn" data-pgs-bench-half="${side}" ${
                activeCount <= halfTarget ? "disabled" : ""
              } title="Deterministically bench lowest-cost non-LEADER/non-ELITE troops down to ${halfTarget} models">✂ Bench Half</button>
                    <button type="button" class="mini-btn" data-pgs-restore-full="${side}" ${
                activeCount >= totalCount ? "disabled" : ""
              } title="Restore all ${totalCount} models to Active">↺ Restore Full</button>
                  </div>
                </div>
              `;
            })()
          : this.launchMode === "scenario_match" &&
            this.scenarioId === "relic_hunt"
          ? (() => {
              const totalWeight = resolved.profiles.reduce(
                (s, p) => s + computeRelicHuntModelWeight(p),
                0
              );
              const heavyCount = resolved.profiles.filter(
                (p) => computeRelicHuntModelWeight(p) >= 2
              ).length;
              return `
                <div class="pgs-half-force-bar" data-pgs-relic-cap="${side}">
                  <span class="pgs-half-force-status">⛪ Initial Wave Cap: <strong>6</strong> (Weight ${totalWeight}${
                heavyCount > 0 ? `, ${heavyCount}× 40mm+ = ×2` : ""
              }) • Excess → Turn-Start D3 Reinforcements</span>
                </div>
              `;
            })()
          : this.launchMode === "scenario_match" &&
            this.scenarioId === "supply_raid"
          ? (() => {
              const stNow = this.store.getState();
              const sr = readSupplyRaidData(stNow);
              const sCnt = countSupplyRaidForceModels(
                stNow,
                this.store.getRuleset().catalog,
                "south"
              );
              const nCnt = countSupplyRaidForceModels(
                stNow,
                this.store.getRuleset().catalog,
                "north"
              );
              const isAtk = sr
                ? sr.attackerSide === side
                : side === "south"
                ? sCnt >= nCnt
                : nCnt > sCnt;
              const tied = Boolean(sr?.rolesWereTied || sCnt === nCnt);
              return `
                <div class="pgs-half-force-bar" data-pgs-supply-role="${side}">
                  <span class="pgs-half-force-status">${
                    isAtk
                      ? "⚔ <strong>Attacker</strong> (Cap 6+D3 • Destroy Caches)"
                      : "🛡 <strong>Defender</strong> (Cap 6 • Defend Caches)"
                  }</span>
                  ${
                    tied && side === "south"
                      ? `<button type="button" class="mini-btn" data-pgs-swap-supply-roles title="Model counts are tied — flip Attacker/Defender roles">⇄ Flip Roles</button>`
                      : ""
                  }
                </div>
              `;
            })()
          : "";

      statusHtml = `
        <div class="msm-force-status">
          <div class="msm-force-meta-row">
            <strong>${escapeHtml(resolved.summaryText)}</strong>
            ${legalBadge}
          </div>
          ${scenarioIIWarnHtml}
          ${scenarioVIIIHalfForceHtml}
          ${rosterDrawerHtml}
          ${unscriptedHtml}
        </div>
      `;
    }

    const clipStatusHtml = clipStatus
      ? `<div class="clip-status-pill ${
          clipStatus.tone === "ok" ? "ok" : "warn"
        }">${clipStatus.tone === "ok" ? "✓" : "⚠"} ${escapeHtml(
          clipStatus.text
        )}</div>`
      : "";

    const ctrl = this.controllers[side];

    return `
      <section class="pgs-force-card msm-force-card msm-force-${side}" id="pgs-force-${side}" data-pgs-force-card="${side}">
        <div class="pgs-force-head">
          <span class="dz-owner-badge side-${side}" title="${dzEdgeHint} Deployment Zone">${dzBadge}</span>
          <div class="segmented-group msm-ctrl-seg" role="group" aria-label="${side} controller">
            <button type="button" class="seg-btn ${
              ctrl === "human" ? "active" : ""
            }" data-pgs-ctrl="${side}:human" title="Human player controls ${dzBadge}">👤 Human</button>
            <button type="button" class="seg-btn ${
              ctrl === "ai" ? "active" : ""
            }" data-pgs-ctrl="${side}:ai" title="Sparring Bot controls ${dzBadge}">🤖 Bot</button>
          </div>
        </div>
        <select id="pgs-force-sel-${side}" class="field-input compact-select" data-pgs-force-sel="${side}" aria-label="${
      side === "south" ? "South" : "North"
    } Force Roster">
          ${opts
            .map(
              (o) =>
                `<option value="${escapeHtml(o.key)}" ${
                  o.key === selectedKey ? "selected" : ""
                }>${escapeHtml(o.label)}</option>`
            )
            .join("")}
        </select>
        <div class="pgs-import-row">
          <button
            type="button"
            class="action-btn brass-btn compact-btn"
            data-pgs-paste-clip="${side}"
            title="Read Trench Companion JSON directly from clipboard"
          >
            📋 Paste JSON
          </button>
          <label class="action-btn secondary-btn compact-btn msm-file-lbl">
            📁 Load .json
            <input type="file" class="hidden" accept=".json,application/json" data-pgs-file="${side}" />
          </label>
          ${
            selectedKey === "custom_json" || showCustom
              ? `<button type="button" class="action-btn ghost-btn compact-btn pgs-ta-toggle" data-pgs-toggle-ta="${side}" title="Toggle raw JSON paste box">${
                  showCustom ? "Hide" : "Box"
                }</button>`
              : ""
          }
        </div>
        ${clipStatusHtml}
        ${
          showCustom
            ? `
              <div class="msm-custom-json-box">
                <textarea
                  class="field-input paste-textarea msm-custom-ta"
                  rows="3"
                  data-pgs-custom-ta="${side}"
                  spellcheck="false"
                  placeholder='Paste Trench Companion JSON (Ctrl+V) for ${
                    side === "south" ? "South" : "North"
                  } Force...'
                >${escapeHtml(this.customJsonBySide[side])}</textarea>
                <div class="pgs-import-row">
                  <button type="button" class="action-btn primary-btn compact-btn" data-pgs-load-ta="${side}">
                    Load JSON
                  </button>
                  <span class="rs-micro-hint"><kbd>Ctrl+V</kbd> auto-loads</span>
                </div>
              </div>
            `
            : ""
        }
        ${statusHtml}
      </section>
    `;
  }

  private clearPartnerHighlightIfOwned(): void {
    if (!this.partnerHighlightActive) return;
    this.partnerHighlightActive = false;
    this.callbacks.onHoverPartnerUnit?.(null);
  }

  private render(): void {
    this.clearPartnerHighlightIfOwned();
    if (!this.isOpen()) {
      this.rootEl.classList.add("hidden");
      this.rootEl.innerHTML = "";
      return;
    }

    const gen = this.recomputePreview();
    const audit = gen.audit;
    const liveTerrainCount = this.store.getState().terrain.length || gen.terrain.length;
    const scenarios = listRegisteredScenarios();
    const activeScenario = getScenarioDescriptor(this.scenarioId);
    const allowedArchetypes: readonly BattlefieldArchetypeId[] =
      this.launchMode === "scenario_match"
        ? activeScenario.allowedArchetypes
        : (["no_mans_land", "decimated_ruins", "trench_lines"] as const);
    const archetypeLabels: Record<BattlefieldArchetypeId, string> = {
      no_mans_land: "No Man's Land",
      decimated_ruins: "Decimated Ruins",
      trench_lines: "Trench Lines",
    };
    const archetypeLocked =
      this.launchMode === "scenario_match" && allowedArchetypes.length <= 1;

    const southResolved =
      this.launchMode === "scenario_match"
        ? this.resolveForceSelection("south")
        : null;
    const northResolved =
      this.launchMode === "scenario_match"
        ? this.resolveForceSelection("north")
        : null;
    const southName =
      southResolved && !("error" in southResolved)
        ? southResolved.name
        : this.store.getState().rosters.south.name || "South";
    const northName =
      northResolved && !("error" in northResolved)
        ? northResolved.name
        : this.store.getState().rosters.north.name || "North";

    const launchBlockedZeroActive =
      this.launchMode === "scenario_match" &&
      ((southResolved &&
        ("error" in southResolved || southResolved.profiles.length === 0)) ||
        (northResolved &&
          ("error" in northResolved || northResolved.profiles.length === 0)));

    const auditTooltip = [
      audit.expectedObjectives > 0
        ? `Objectives 60mm: ${audit.saint60mmReachableObjectives}/${audit.expectedObjectives}`
        : "Sandbox Free Layout",
      `DZ Staging S:${audit.southProtectedDzSlots} / N:${audit.northProtectedDzSlots}`,
      `${audit.saint60mmDistinctCrossingRoutes}x 60mm Routes`,
      audit.noBowlingAlleys ? "0 Bowling Alleys" : "Sightline Open",
      audit.quotasMet ? "p. 32 Quotas Met" : "Partial Quotas",
    ].join(" • ");

    const showAsymBuilderRow =
      this.launchMode === "scenario_match" &&
      (this.symmetry === "asymmetric" || this.hasManualTerrainEditSinceGen);

    this.rootEl.innerHTML = `
      <div class="pgs-scroll-body">
        <div class="pgs-mode-switch" role="tablist" aria-label="Setup Mode">
          <button
            type="button"
            class="pgs-mode-btn ${
              this.launchMode === "scenario_match" ? "active" : ""
            }"
            role="tab"
            aria-selected="${
              this.launchMode === "scenario_match" ? "true" : "false"
            }"
            data-pgs-mode="scenario_match"
          >
            ⚔ Scenario Match
          </button>
          <button
            type="button"
            class="pgs-mode-btn ${
              this.launchMode === "standalone_map" ? "active" : ""
            }"
            role="tab"
            aria-selected="${
              this.launchMode === "standalone_map" ? "true" : "false"
            }"
            data-pgs-mode="standalone_map"
          >
            🌍 Standalone Map
          </button>
        </div>

        <section class="pgs-section" aria-label="Battlefield & Scenario Controls">
          ${
            this.launchMode === "scenario_match"
              ? `
                <div class="pgs-field">
                  <label class="field-label pgs-lbl" for="pgs-scenario">Scenario</label>
                  <select id="pgs-scenario" class="field-input compact-select">
                    ${scenarios
                      .map(
                        (s) =>
                          `<option value="${escapeHtml(s.id)}" ${
                            s.id === this.scenarioId ? "selected" : ""
                          }>${escapeHtml(s.name)} (${s.maxTurns}T)</option>`
                      )
                      .join("")}
                  </select>
                  <div class="pgs-scenario-summary" data-pgs-scenario-summary>${escapeHtml(
                    activeScenario.rulesSummaryLine
                  )}</div>
                </div>
              `
              : `
                <label class="checkbox-row pgs-inline-chk">
                  <input type="checkbox" id="pgs-sandbox-anchor" ${
                    this.anchorObjectivesInSandbox ? "checked" : ""
                  } />
                  <span>Anchor 5 Objective Ruins</span>
                </label>
              `
          }

          <div class="pgs-two-col">
            <div class="pgs-field">
              <label class="field-label pgs-lbl" for="pgs-board-size">Size</label>
              <select id="pgs-board-size" class="field-input compact-select">
                <option value="36" ${
                  this.boardSize === 36 ? "selected" : ""
                }>36" × 36"</option>
                <option value="48" ${
                  this.boardSize === 48 ? "selected" : ""
                }>48" × 48"</option>
              </select>
            </div>

            <div class="pgs-field">
              <label class="field-label pgs-lbl" for="pgs-archetype">Archetype${
                archetypeLocked ? " 🔒" : ""
              }</label>
              <select id="pgs-archetype" class="field-input compact-select" ${
                archetypeLocked ? "disabled" : ""
              } title="${
                archetypeLocked
                  ? `${escapeHtml(activeScenario.name)} uses ${escapeHtml(
                      archetypeLabels[allowedArchetypes[0]]
                    )}`
                  : "Select Battlefield Archetype"
              }">
                ${allowedArchetypes
                  .map(
                    (archId) =>
                      `<option value="${archId}" ${
                        this.archetype === archId ? "selected" : ""
                      }>${escapeHtml(archetypeLabels[archId])}</option>`
                  )
                  .join("")}
              </select>
            </div>
          </div>

          <div class="pgs-field">
            <label class="field-label pgs-lbl" for="pgs-symmetry">Symmetry</label>
            <select id="pgs-symmetry" class="field-input compact-select">
              <option value="rotational_180" ${
                this.symmetry === "rotational_180" ? "selected" : ""
              }>180° Rotational</option>
              <option value="quasi_symmetric" ${
                this.symmetry === "quasi_symmetric" ? "selected" : ""
              }>Quasi-Symmetric</option>
              <option value="asymmetric" ${
                this.symmetry === "asymmetric" ? "selected" : ""
              }>Asymmetric</option>
            </select>
          </div>

          ${
            showAsymBuilderRow
              ? `
                <div class="pgs-asym-row" data-pgs-asym-notice>
                  <span class="pgs-asym-badge">${
                    this.hasManualTerrainEditSinceGen
                      ? "🛠 Asymmetric Edit (Non-builder chooses DZ, p. 32)"
                      : "Asymmetric Layout (Non-builder chooses DZ, p. 32)"
                  }</span>
                  <select id="pgs-ter-builder" class="field-input compact-select" aria-label="Terrain Builder Side">
                    <option value="south" ${
                      this.terrainBuilderSide === "south" ? "selected" : ""
                    }>Builder: ${escapeHtml(southName)}</option>
                    <option value="north" ${
                      this.terrainBuilderSide === "north" ? "selected" : ""
                    }>Builder: ${escapeHtml(northName)}</option>
                  </select>
                </div>
              `
              : ""
          }

          <div class="pgs-seed-row">
            <label class="field-label no-margin pgs-lbl" for="pgs-seed">Seed</label>
            <input
              id="pgs-seed"
              type="text"
              class="field-input pgs-seed-input"
              value="${escapeHtml(this.seedInput)}"
              spellcheck="false"
            />
            <button type="button" id="pgs-reroll-seed" class="action-btn secondary-btn compact-btn" title="Generate a new seeded battlefield">
              🎲 Reroll
            </button>
            <button type="button" id="pgs-open-spawner" class="action-btn ghost-btn compact-btn" title="Open Spawner to add or customize terrain prefabs">
              🧱 Spawner
            </button>
          </div>

          <details class="pgs-audit-banner ${
            audit.passed ? "audit-ok" : "audit-warn"
          }" id="pgs-audit-banner" ${this.auditDetailsOpen ? "open" : ""}>
            <summary class="pgs-audit-summary" title="${escapeHtml(
              auditTooltip
            )}">
              <strong class="pgs-audit-label">${
                audit.passed
                  ? "✓ Golden Rules Verified"
                  : "⚠ Partial Audit Fallback"
              }</strong>
              <span class="pgs-audit-meta">${liveTerrainCount} pcs • ${Math.round(
      audit.elapsedMs
    )}ms</span>
            </summary>
            <div class="msm-audit-pills pgs-audit-pills">
              <span class="msm-audit-pill">${
                audit.expectedObjectives > 0
                  ? `☩ ${audit.saint60mmReachableObjectives}/${audit.expectedObjectives} Objectives 60mm`
                  : "Sandbox Free Layout"
              }</span>
              <span class="msm-audit-pill">🛡 DZ Staging S:${
                audit.southProtectedDzSlots
              } / N:${audit.northProtectedDzSlots}</span>
              <span class="msm-audit-pill">🐘 ${
                audit.saint60mmDistinctCrossingRoutes
              }× 60mm Routes</span>
              <span class="msm-audit-pill">${
                audit.noBowlingAlleys ? "✓ 0 Bowling Alleys" : "⚠ Sightline Open"
              }</span>
              <span class="msm-audit-pill">${
                audit.quotasMet ? "✓ p. 32 Quotas" : "⚠ Partial Quotas"
              }</span>
            </div>
          </details>
        </section>

        ${
          this.launchMode === "scenario_match"
            ? `
              <section class="pgs-section" aria-label="Match Mode and Forces">
                <div class="pgs-ctrl-preset-row">
                  <div class="segmented-group pgs-ctrl-preset-seg" role="group" aria-label="Match Mode">
                    <button type="button" class="seg-btn ${
                      this.controllers.south === "human" &&
                      this.controllers.north === "ai"
                        ? "active"
                        : ""
                    }" data-pgs-ctrl-preset="human_ai">👤 vs 🤖 Bot</button>
                    <button type="button" class="seg-btn ${
                      this.controllers.south === "human" &&
                      this.controllers.north === "human"
                        ? "active"
                        : ""
                    }" data-pgs-ctrl-preset="human_human">👤 vs 👤 Hotseat</button>
                    <button type="button" class="seg-btn ${
                      this.controllers.south === "ai" &&
                      this.controllers.north === "ai"
                        ? "active"
                        : ""
                    }" data-pgs-ctrl-preset="ai_ai">🤖 vs 🤖 Bot Duel</button>
                  </div>
                </div>
                <div class="pgs-forces-stack">
                  ${this.renderForceCard("south")}
                  ${this.renderForceCard("north")}
                </div>
              </section>
            `
            : `
              <div class="pgs-sandbox-note">
                Drag, rotate, or add terrain prefabs directly on the canvas (<kbd>Ctrl+Z</kbd> safe). Click <strong>Done</strong> when ready to build your sandbox table.
              </div>
            `
        }
      </div>

      <div class="pgs-sticky-footer">
        ${
          this.launchMode === "scenario_match"
            ? `
              <button
                type="button"
                id="pgs-lock-terrain"
                class="action-btn primary-btn pgs-primary-cta"
                ${launchBlockedZeroActive ? "disabled" : ""}
                title="${
                  launchBlockedZeroActive
                    ? "Each force must have at least 1 Active model"
                    : "Lock generated terrain and roll off for Deployment Zones"
                }"
              >
                ${
                  launchBlockedZeroActive
                    ? "Select ≥1 Active Model per Force"
                    : "🔒 Lock Terrain &amp; Roll Off DZs →"
                }
              </button>
            `
            : `
              <button
                type="button"
                id="pgs-done-sandbox"
                class="action-btn primary-btn pgs-primary-cta"
                title="Close Map Generator and keep generated terrain in free Sandbox (Ctrl+Z safe)"
              >
                ✓ Done (Edit Sandbox)
              </button>
            `
        }
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-mode]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextMode = btn.dataset.pgsMode as SetupLaunchMode;
          if (nextMode === this.launchMode) return;
          this.open(nextMode);
        });
      });

    this.rootEl
      .querySelector<HTMLSelectElement>("#pgs-scenario")
      ?.addEventListener("change", (e) => {
        this.scenarioId = (e.target as HTMLSelectElement).value;
        const desc = getScenarioDescriptor(this.scenarioId);
        if (
          desc.allowedArchetypes.length > 0 &&
          !desc.allowedArchetypes.includes(this.archetype)
        ) {
          this.archetype = desc.defaultArchetype;
        }
        this.enforceHuntForHeroesAllSides();
        this.hasManualTerrainEditSinceGen = false;
        this.regenerateCurrentBoard();
        this.render();
      });

    this.rootEl
      .querySelector<HTMLInputElement>("#pgs-sandbox-anchor")
      ?.addEventListener("change", (e) => {
        this.anchorObjectivesInSandbox = (e.target as HTMLInputElement).checked;
        this.regenerateCurrentBoard();
        this.render();
      });

    this.rootEl
      .querySelector<HTMLSelectElement>("#pgs-board-size")
      ?.addEventListener("change", (e) => {
        this.boardSize =
          Number((e.target as HTMLSelectElement).value) === 48 ? 48 : 36;
        this.regenerateCurrentBoard({ fitBoard: true });
        this.render();
      });

    this.rootEl
      .querySelector<HTMLSelectElement>("#pgs-archetype")
      ?.addEventListener("change", (e) => {
        this.archetype = (e.target as HTMLSelectElement)
          .value as BattlefieldArchetypeId;
        this.regenerateCurrentBoard();
        this.render();
      });

    this.rootEl
      .querySelector<HTMLSelectElement>("#pgs-symmetry")
      ?.addEventListener("change", (e) => {
        this.symmetry = (e.target as HTMLSelectElement)
          .value as MatchSymmetryMode;
        this.hasManualTerrainEditSinceGen = false;
        this.regenerateCurrentBoard();
        this.render();
      });

    this.rootEl
      .querySelector<HTMLSelectElement>("#pgs-ter-builder")
      ?.addEventListener("change", (e) => {
        this.terrainBuilderSide = (e.target as HTMLSelectElement).value as Side;
        this.syncRostersAndControllersToLiveTerrainReview();
      });

    this.rootEl
      .querySelector<HTMLInputElement>("#pgs-seed")
      ?.addEventListener("change", (e) => {
        this.seedInput = (e.target as HTMLInputElement).value.trim() || "101";
        this.hasManualTerrainEditSinceGen = false;
        this.regenerateCurrentBoard();
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#pgs-reroll-seed")
      ?.addEventListener("click", () => {
        const prevSeed = hashSeedInput(this.seedInput);
        let nextSeed = Math.floor(100 + Math.random() * 99899);
        if (nextSeed === prevSeed) {
          nextSeed = ((prevSeed + 137) % 99991) + 1;
        }
        this.seedInput = String(nextSeed);
        this.hasManualTerrainEditSinceGen = false;
        this.regenerateCurrentBoard();
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#pgs-open-spawner")
      ?.addEventListener("click", () => {
        if (this.callbacks.onOpenSpawner) {
          this.callbacks.onOpenSpawner();
          return;
        }
        const dockRoot =
          this.rootEl.closest("#spawner-drawer") ??
          this.rootEl.parentElement?.parentElement?.parentElement ??
          null;
        dockRoot
          ?.querySelector<HTMLButtonElement>("#left-tab-spawner")
          ?.click();
      });

    this.rootEl
      .querySelector<HTMLDetailsElement>("#pgs-audit-banner")
      ?.addEventListener("toggle", (e) => {
        this.auditDetailsOpen = Boolean((e.target as HTMLDetailsElement).open);
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-ctrl-preset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const preset = btn.dataset.pgsCtrlPreset;
          if (preset === "human_ai") {
            this.controllers = { south: "human", north: "ai" };
          } else if (preset === "human_human") {
            this.controllers = { south: "human", north: "human" };
          } else if (preset === "ai_ai") {
            this.controllers = { south: "ai", north: "ai" };
          }
          this.syncRostersAndControllersToLiveTerrainReview();
          this.render();
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-ctrl]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [sideStr, kindStr] = (btn.dataset.pgsCtrl ?? "").split(":");
          if (
            (sideStr === "south" || sideStr === "north") &&
            (kindStr === "human" || kindStr === "ai")
          ) {
            this.controllers[sideStr] = kindStr;
            this.syncRostersAndControllersToLiveTerrainReview();
            this.render();
          }
        });
      });

    this.rootEl
      .querySelectorAll<HTMLSelectElement>("[data-pgs-force-sel]")
      .forEach((sel) => {
        sel.addEventListener("change", () => {
          const side = sel.dataset.pgsForceSel as Side;
          if (side === "south") this.southForceKey = sel.value;
          else this.northForceKey = sel.value;
          this.clipboardStatusBySide[side] = null;
          this.rosterDrawerOpenOverride[side] = null;
          if (sel.value === "custom_json") {
            this.customEditorOpenSide = side;
          } else if (this.customEditorOpenSide === side) {
            this.customEditorOpenSide = null;
          }
          this.syncRostersAndControllersToLiveTerrainReview();
          this.render();
        });
      });

    this.rootEl
      .querySelectorAll<HTMLElement>(".pgs-ft-pair-row[data-ft-unit-a][data-ft-unit-b]")
      .forEach((row) => {
        const unitA = row.dataset.ftUnitA ?? "";
        const unitB = row.dataset.ftUnitB ?? "";
        if (!unitA || !unitB) return;
        const enter = (): void => {
          const units = this.store.getState().units;
          if (units[unitB]) {
            this.partnerHighlightActive = true;
            this.callbacks.onHoverPartnerUnit?.(unitB, units[unitA] ? unitA : null);
          } else if (units[unitA]) {
            this.partnerHighlightActive = true;
            this.callbacks.onHoverPartnerUnit?.(unitA, null);
          }
        };
        const leave = (): void => {
          this.clearPartnerHighlightIfOwned();
        };
        row.addEventListener("pointerenter", enter);
        row.addEventListener("pointerleave", leave);
        row.addEventListener("focus", enter);
        row.addEventListener("blur", leave);
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-ft-unpair]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          this.clearPartnerHighlightIfOwned();
          const [sideStr, ftId] = (btn.dataset.pgsFtUnpair ?? "").split(":");
          if ((sideStr !== "south" && sideStr !== "north") || !ftId) return;
          const pool = this.ensureSidePool(sideStr);
          if ("error" in pool) return;
          const ruleset = this.store.getRuleset();
          const activeProfiles = pool.models
            .filter((m) => !m.benched)
            .map((m) => m.profile);
          const curVal = validateSideFireteamPairings(
            activeProfiles,
            ruleset.catalog,
            pool.faction
          );
          const nextPairs = curVal.pairs
            .filter((p) => p.fireteamId !== ftId)
            .map((p, idx) => ({
              fireteamId: `ft_${idx + 1}`,
              unitAId: p.unitAId,
              unitBId: p.unitBId,
              kind: p.kind,
            }));
          applyFireteamPairingsToProfiles(
            pool.models.map((m) => m.profile),
            nextPairs
          );
          this.syncRostersAndControllersToLiveTerrainReview();
          this.render();
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-ft-add]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.pgsFtAdd as Side;
          if (side !== "south" && side !== "north") return;
          const selA = this.rootEl.querySelector<HTMLSelectElement>(
            `[data-pgs-ft-sel-a="${side}"]`
          );
          const selB = this.rootEl.querySelector<HTMLSelectElement>(
            `[data-pgs-ft-sel-b="${side}"]`
          );
          const idA = selA?.value ?? "";
          const idB = selB?.value ?? "";
          if (!idA || !idB || idA === idB) {
            this.callbacks.onToast(
              "Pick two different unpaired models to form a Fireteam.",
              "error"
            );
            return;
          }
          const pool = this.ensureSidePool(side);
          if ("error" in pool) return;
          const ruleset = this.store.getRuleset();
          const activeProfiles = pool.models
            .filter((m) => !m.benched)
            .map((m) => m.profile);
          const pA = activeProfiles.find((p) => p.id === idA);
          const pB = activeProfiles.find((p) => p.id === idB);
          if (!pA || !pB) return;
          const elig = evaluatePairEligibility(
            pA,
            pB,
            ruleset.catalog,
            pool.faction
          );
          if (!elig.eligible || !elig.kind) {
            this.callbacks.onToast(
              elig.reason ?? "Selected models cannot form a Fireteam.",
              "error"
            );
            return;
          }
          const curVal = validateSideFireteamPairings(
            activeProfiles,
            ruleset.catalog,
            pool.faction
          );
          const nextPairs = [
            ...curVal.pairs.map((p, idx) => ({
              fireteamId: `ft_${idx + 1}`,
              unitAId: p.unitAId,
              unitBId: p.unitBId,
              kind: p.kind,
            })),
            {
              fireteamId: `ft_${curVal.pairs.length + 1}`,
              unitAId: idA,
              unitBId: idB,
              kind: elig.kind,
            },
          ];
          applyFireteamPairingsToProfiles(
            pool.models.map((m) => m.profile),
            nextPairs
          );
          const reCheck = validateSideFireteamPairings(
            activeProfiles,
            ruleset.catalog,
            pool.faction
          );
          if (!reCheck.valid) {
            // Roll back if cap exceeded
            applyFireteamPairingsToProfiles(
              pool.models.map((m) => m.profile),
              curVal.pairs.map((p, idx) => ({
                fireteamId: `ft_${idx + 1}`,
                unitAId: p.unitAId,
                unitBId: p.unitBId,
                kind: p.kind,
              }))
            );
            this.callbacks.onToast(
              reCheck.violations[0] ?? "Fireteam cap exceeded.",
              "error"
            );
            return;
          }
          this.syncRostersAndControllersToLiveTerrainReview();
          this.callbacks.onToast(
            `Linked 🔗 [${pA.code}] + [${pB.code}] (${elig.label}).`,
            "success"
          );
          this.render();
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-bench-half]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.pgsBenchHalf as Side;
          if (side === "south" || side === "north") {
            this.benchHalfForce(side);
          }
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-restore-full]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.pgsRestoreFull as Side;
          if (side === "south" || side === "north") {
            this.restoreFullForce(side);
          }
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("[data-pgs-swap-supply-roles]")
      ?.addEventListener("click", () => {
        this.isInternalStoreMutation = true;
        try {
          this.store.applyMatchStateMutation((draft) => {
            toggleSupplyRaidTiedRoles(draft, this.store.getRuleset());
          });
        } finally {
          this.isInternalStoreMutation = false;
        }
        this.render();
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-paste-clip]")
      .forEach((btn) => {
        btn.addEventListener("click", async () => {
          const side = btn.dataset.pgsPasteClip as Side;
          const res = await attemptClipboardWarbandImport(
            this.store.getRuleset()
          );
          if (res.ok && res.rawJson && res.warband) {
            this.loadCustomWarbandJson(side, res.rawJson);
            if (res.statusText) {
              this.clipboardStatusBySide[side] = {
                tone: "ok",
                text: res.statusText,
              };
              this.render();
            }
            this.callbacks.onToast(
              `${side === "south" ? "South" : "North"}: ${
                this.clipboardStatusBySide[side]?.text ?? "Warband loaded"
              }`,
              "success"
            );
            return;
          }

          if (res.rawJson) {
            this.customJsonBySide[side] = res.rawJson;
          }
          if (side === "south") this.southForceKey = "custom_json";
          else this.northForceKey = "custom_json";
          this.customEditorOpenSide = side;
          this.clipboardStatusBySide[side] = {
            tone: "warn",
            text:
              res.fallbackReason ??
              "Clipboard unavailable — paste JSON with Ctrl+V below and click Load JSON.",
          };
          this.render();
          this.rootEl
            .querySelector<HTMLTextAreaElement>(`[data-pgs-custom-ta="${side}"]`)
            ?.focus();
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-toggle-ta]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.pgsToggleTa as Side;
          this.customEditorOpenSide =
            this.customEditorOpenSide === side ? null : side;
          this.render();
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-load-ta]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.pgsLoadTa as Side;
          const ta = this.rootEl.querySelector<HTMLTextAreaElement>(
            `[data-pgs-custom-ta="${side}"]`
          );
          const raw = ta ? ta.value : this.customJsonBySide[side];
          this.loadCustomWarbandJson(side, raw);
        });
      });

    this.rootEl
      .querySelectorAll<HTMLTextAreaElement>("[data-pgs-custom-ta]")
      .forEach((ta) => {
        ta.addEventListener("input", () => {
          const side = ta.dataset.pgsCustomTa as Side;
          this.customJsonBySide[side] = ta.value;
        });
        ta.addEventListener("paste", () => {
          const side = ta.dataset.pgsCustomTa as Side;
          window.setTimeout(() => {
            this.customJsonBySide[side] = ta.value;
            if (!ta.value.trim()) return;
            const parsed = parseTrenchCompanionWarband(
              ta.value,
              this.store.getRuleset(),
              []
            );
            if (parsed.ok) {
              this.loadCustomWarbandJson(side, ta.value);
            }
          }, 0);
        });
      });

    this.rootEl
      .querySelectorAll<HTMLInputElement>("[data-pgs-file]")
      .forEach((inp) => {
        inp.addEventListener("change", async () => {
          const side = inp.dataset.pgsFile as Side;
          const file = inp.files?.[0];
          if (!file) return;
          const text = (await file.text()).replace(/^\uFEFF/, "");
          const ok = this.loadCustomWarbandJson(side, text);
          if (!ok) {
            this.customEditorOpenSide = side;
            this.render();
          }
        });
      });

    this.rootEl
      .querySelectorAll<HTMLDetailsElement>("[data-pgs-roster-details]")
      .forEach((det) => {
        det.addEventListener("toggle", () => {
          const side = det.dataset.pgsRosterDetails as Side;
          if (side === "south" || side === "north") {
            this.rosterDrawerOpenOverride[side] = Boolean(det.open);
          }
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-unit-chip]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [sideStr, idxStr] = (btn.dataset.pgsUnitChip ?? "").split(":");
          const idx = Number.parseInt(idxStr ?? "", 10);
          if (
            (sideStr === "south" || sideStr === "north") &&
            Number.isFinite(idx)
          ) {
            this.toggleUnitBench(sideStr, idx);
          }
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-pgs-bench-action]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [sideStr, action] = (btn.dataset.pgsBenchAction ?? "").split(
            ":"
          );
          if (sideStr !== "south" && sideStr !== "north") return;
          if (action === "all_active") {
            this.setAllUnitsActive(sideStr);
          } else if (action === "reset_auto") {
            this.resetAutoBench(sideStr);
          }
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#pgs-lock-terrain")
      ?.addEventListener("click", () => {
        this.lockTerrainAndStartRollOff();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#pgs-done-sandbox")
      ?.addEventListener("click", () => {
        this.closeStandalone();
        this.callbacks.onToast(
          "Saved generated battlefield into free Sandbox (Ctrl+Z to undo).",
          "success"
        );
      });
  }
}
