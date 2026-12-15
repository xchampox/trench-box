import { hashSeedInput, initializeScenarioMatch } from "../engine/matchLoop";
import type { EngineStore } from "../engine/state";
import type {
  BattlefieldArchetypeId,
  MatchSymmetryMode,
  Side,
  SideControllerKind,
  UnitProfile,
} from "../engine/types";
import {
  classifyUnitUnscriptedNotices,
  parseTrenchCompanionWarband,
  UNSCRIPTED_BASE_BANNER,
  type UnscriptedNotice,
} from "../importers/trenchCompanion";
import { attemptClipboardWarbandImport } from "./clipboardImport";
import {
  APP_VERSION_BADGE_TEXT,
  extractInitialKeywordMarkers,
  generateVerifiedBattlefield,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  SCENARIO_REGISTRY_V1_1,
  STARTER_WARBAND_PRESETS_V1_1,
  validateWarbandRoster,
  type GeneratedBattlefieldResult,
} from "../rulesets/v1_0";
import { makeDraggable, type DraggableController } from "./draggable";
import type { ToastTone } from "./rightSidebar";

export interface MatchSetupModalCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onFitBoard: () => void;
}

type SetupLaunchMode = "scenario_match" | "standalone_map";

interface ForceChoiceOption {
  key: string;
  kind: "preset" | "board" | "fixture" | "custom_json";
  label: string;
  presetId?: string;
  rawJson?: string;
}

interface ResolvedForceRoster {
  name: string;
  faction?: string;
  profiles: UnitProfile[];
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

export class MatchSetupModal {
  private backdropEl: HTMLDivElement;
  private store: EngineStore;
  private callbacks: MatchSetupModalCallbacks;
  private dragCtrl: DraggableController | null = null;

  private launchMode: SetupLaunchMode = "scenario_match";
  private scenarioId = "claim_no_mans_land";
  private boardSize: 36 | 48 = 36;
  private archetype: BattlefieldArchetypeId = "no_mans_land";
  private symmetry: MatchSymmetryMode = "rotational_180";
  private seedInput = "101";
  private startInTerrainReview = false;
  private anchorObjectivesInSandbox = true;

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

  private lastGeneratedPreview: GeneratedBattlefieldResult | null = null;

  constructor(
    mountContainer: HTMLElement,
    store: EngineStore,
    callbacks: MatchSetupModalCallbacks
  ) {
    this.store = store;
    this.callbacks = callbacks;

    this.backdropEl = document.createElement("div");
    this.backdropEl.id = "match-setup-modal";
    this.backdropEl.className = "modal-backdrop hidden";
    this.backdropEl.setAttribute("role", "dialog");
    this.backdropEl.setAttribute("aria-modal", "true");
    this.backdropEl.setAttribute("aria-labelledby", "msm-title");
    mountContainer.appendChild(this.backdropEl);

    this.backdropEl.addEventListener("click", (e) => {
      if (e.target === this.backdropEl) {
        this.close();
      }
    });
  }

  isOpen(): boolean {
    return !this.backdropEl.classList.contains("hidden");
  }

  open(mode?: SetupLaunchMode): void {
    if (mode) {
      this.launchMode = mode;
    }
    const curCfg = this.store.getState().matchConfig;
    if (curCfg) {
      this.scenarioId = curCfg.scenarioId;
      this.archetype = curCfg.archetype;
      this.symmetry = curCfg.symmetry;
      this.seedInput = String(curCfg.seed);
      if (curCfg.controllers) {
        this.controllers = {
          south: curCfg.controllers.south,
          north: curCfg.controllers.north,
        };
      }
      const bw = this.store.getState().board.width;
      this.boardSize = bw >= 44 ? 48 : 36;
    }
    this.recomputePreview();
    this.backdropEl.classList.remove("hidden");
    this.render();
  }

  close(): void {
    if (!this.isOpen()) return;
    this.backdropEl.classList.add("hidden");
    this.dragCtrl?.resetPosition();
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
    if (curRoster.profiles.length > 0) {
      opts.push({
        key: "board",
        kind: "board",
        label: `Current ${side === "south" ? "South" : "North"} Roster (${
          curRoster.name
        } — ${curRoster.profiles.length} models)`,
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
          label = `Fixture: ${parsed["warband-name"]} (${fileName})`;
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

    opts.push({
      key: "custom_json",
      kind: "custom_json",
      label: "📥 Paste / Load Custom Warband .json...",
    });

    return opts;
  }

  private parseJsonIntoRoster(
    rawJsonText: string,
    side: Side
  ): ResolvedForceRoster | { error: string } {
    const ruleset = this.store.getRuleset();
    const cleaned = rawJsonText.replace(/^\uFEFF/, "").trim();
    if (!cleaned) {
      return { error: "Paste or choose a Trench Companion .json warband first." };
    }
    const parsed = parseTrenchCompanionWarband(cleaned, ruleset, []);
    if (!parsed.ok) {
      return { error: parsed.error };
    }

    const wb = parsed.warband;
    const checkedModels = wb.models.filter((m) => m.checked);
    const profiles: UnitProfile[] = checkedModels.map((m, idx) => {
      const initialMarkers = extractInitialKeywordMarkers(
        m.loadout.keywords,
        ruleset
      );
      void initialMarkers;
      return {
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
      };
    });

    if (profiles.length === 0) {
      return { error: "Imported warband contains 0 active models." };
    }

    const unscriptedUnitSummaries = checkedModels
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

    if (wb.isCampaignRoster) {
      const displayDucats =
        wb.ducatRating > 0
          ? wb.ducatRating
          : checkedModels.reduce((sum, m) => sum + (m.stats.costDucats ?? 0), 0);
      const displayGlory =
        wb.gloryRating > 0
          ? wb.gloryRating
          : checkedModels.reduce((sum, m) => sum + (m.stats.costGlory ?? 0), 0);
      return {
        name: wb.warbandName,
        faction: wb.inferredFactionId,
        profiles,
        summaryText: `${displayDucats}D • ${displayGlory}☼ • ${profiles.length} models`,
        isLegalV11: true,
        isCampaignRoster: true,
        campaignDucatRating: displayDucats,
        campaignGloryRating: displayGlory,
        violations: [],
        unscriptedNoticeCount,
        unscriptedUnitSummaries,
      };
    }

    const rep = wb.inferredFactionId
      ? validateWarbandRoster({
          ruleset,
          factionId: wb.inferredFactionId,
          profiles,
        })
      : null;
    const violations = rep
      ? [
          ...rep.rosterViolations,
          ...rep.unitReports.flatMap((u) =>
            u.violations.map((v) => `[${u.code}] ${v}`)
          ),
        ]
      : [];

    return {
      name: wb.warbandName,
      faction: wb.inferredFactionId,
      profiles,
      summaryText: rep
        ? `${rep.totalDucats}D • ${rep.totalGlory}☼ • ${profiles.length} models`
        : `${profiles.length} models`,
      isLegalV11: rep ? rep.valid : true,
      violations,
      unscriptedNoticeCount,
      unscriptedUnitSummaries,
    };
  }

  private resolveForceSelection(side: Side): ResolvedForceRoster | { error: string } {
    const ruleset = this.store.getRuleset();
    const key = side === "south" ? this.southForceKey : this.northForceKey;

    if (key.startsWith("preset:")) {
      const presetId = key.slice("preset:".length);
      const built = instantiateStarterWarbandPreset(ruleset, presetId, side);
      const rep = validateWarbandRoster({
        ruleset,
        factionId: built.faction,
        profiles: built.profiles,
      });
      const violations = [
        ...rep.rosterViolations,
        ...rep.unitReports.flatMap((u) =>
          u.violations.map((v) => `[${u.code}] ${v}`)
        ),
      ];
      return {
        name: built.name,
        faction: built.faction,
        profiles: built.profiles,
        summaryText: `${rep.totalDucats}D • ${rep.totalGlory}☼ • ${built.profiles.length} models (FS ${rep.fieldStrength}/12)`,
        isLegalV11: rep.valid,
        violations,
        unscriptedNoticeCount: 0,
        unscriptedUnitSummaries: [],
      };
    }

    if (key === "board") {
      const cur = this.store.getState().rosters[side];
      if (cur.profiles.length === 0) {
        return { error: `No units currently in ${side} roster.` };
      }
      const profiles = cur.profiles.map((p) => ({
        ...structuredClone(p),
        side,
      }));
      const unscriptedUnitSummaries = profiles
        .map((p) => ({
          code: p.code,
          name: p.name,
          notices: classifyUnitUnscriptedNotices({
            loadout: p.loadout,
            factionId: p.factionId ?? cur.faction,
          }),
        }))
        .filter((u) => u.notices.length > 0);
      const unscriptedNoticeCount = unscriptedUnitSummaries.reduce(
        (sum, u) => sum + u.notices.length,
        0
      );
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
      if (isBoardCampaign) {
        return {
          name: cur.name,
          faction: cur.faction,
          profiles,
          summaryText: `${totalExportedDucats}D • ${totalExportedGlory}☼ • ${profiles.length} models`,
          isLegalV11: true,
          isCampaignRoster: true,
          campaignDucatRating: totalExportedDucats,
          campaignGloryRating: totalExportedGlory,
          violations: [],
          unscriptedNoticeCount,
          unscriptedUnitSummaries,
        };
      }
      const rep = cur.faction
        ? validateWarbandRoster({
            ruleset,
            factionId: cur.faction,
            profiles,
          })
        : null;
      const violations = rep
        ? [
            ...rep.rosterViolations,
            ...rep.unitReports.flatMap((u) =>
              u.violations.map((v) => `[${u.code}] ${v}`)
            ),
          ]
        : [];
      return {
        name: cur.name,
        faction: cur.faction,
        profiles,
        summaryText: rep
          ? `${rep.totalDucats}D • ${rep.totalGlory}☼ • ${profiles.length} models`
          : `${profiles.length} board models`,
        isLegalV11: rep ? rep.valid : true,
        violations,
        unscriptedNoticeCount,
        unscriptedUnitSummaries,
      };
    }

    if (key.startsWith("fixture:")) {
      const opts = this.buildForceOptions(side);
      const match = opts.find((o) => o.key === key);
      if (!match?.rawJson) {
        return { error: "Fixture file not found." };
      }
      return this.parseJsonIntoRoster(match.rawJson, side);
    }

    return this.parseJsonIntoRoster(this.customJsonBySide[side], side);
  }

  private recomputePreview(): GeneratedBattlefieldResult {
    const ruleset = this.store.getRuleset();
    const anchor =
      this.launchMode === "scenario_match"
        ? true
        : this.anchorObjectivesInSandbox;
    const generated = generateVerifiedBattlefield({
      board: { width: this.boardSize, height: this.boardSize },
      archetype: this.archetype,
      symmetry: this.symmetry,
      seed: hashSeedInput(this.seedInput),
      anchorClaimNoMansLandObjectives: anchor,
      ruleset,
    });
    this.lastGeneratedPreview = generated;
    return generated;
  }

  private applyLiveMapPreviewToSandboxBoard(): void {
    const gen = this.recomputePreview();
    this.store.applyMatchStateMutation((draft) => {
      draft.board = { width: gen.board.width, height: gen.board.height };
      draft.terrain = structuredClone(gen.terrain);
      draft.deploymentZones = structuredClone(gen.deploymentZones);
      draft.scenarioMarkers = structuredClone(gen.scenarioMarkers);
      draft.matchConfig = null;
      draft.scenarioState = null;
      draft.activeActivation = null;
    });
    this.callbacks.onFitBoard();
    this.callbacks.onToast(
      `Previewed ${this.boardSize}"×${this.boardSize}" ${this.archetype.replaceAll(
        "_",
        " "
      )} map (Seed ${gen.seed}) on board.`,
      "info"
    );
  }

  private handleLaunch(): void {
    const gen = this.recomputePreview();
    const ruleset = this.store.getRuleset();

    if (this.launchMode === "standalone_map") {
      this.store.applyMatchStateMutation((draft) => {
        draft.board = { width: gen.board.width, height: gen.board.height };
        draft.terrain = structuredClone(gen.terrain);
        draft.deploymentZones = structuredClone(gen.deploymentZones);
        draft.scenarioMarkers = structuredClone(gen.scenarioMarkers);
        draft.matchConfig = null;
        draft.scenarioState = null;
        draft.activeActivation = null;
      });
      this.callbacks.onFitBoard();
      this.close();
      this.callbacks.onToast(
        `Generated ${this.boardSize}"×${this.boardSize}" ${this.archetype.replaceAll(
          "_",
          " "
        )} battlefield into Sandbox (Seed ${gen.seed} • Ctrl+Z to undo).`,
        "success"
      );
      return;
    }

    const southRes = this.resolveForceSelection("south");
    if ("error" in southRes) {
      this.callbacks.onToast(`South Force: ${southRes.error}`, "error");
      return;
    }
    const northRes = this.resolveForceSelection("north");
    if ("error" in northRes) {
      this.callbacks.onToast(`North Force: ${northRes.error}`, "error");
      return;
    }

    const descriptor = getScenarioDescriptor(this.scenarioId);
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
        },
        terrain: gen.terrain,
        deploymentZones: gen.deploymentZones,
        scenarioMarkers: gen.scenarioMarkers,
        southRoster: {
          name: southRes.name,
          faction: southRes.faction,
          profiles: southRes.profiles,
        },
        northRoster: {
          name: northRes.name,
          faction: northRes.faction,
          profiles: northRes.profiles,
        },
        startInTerrainReview: this.startInTerrainReview,
      });
    });

    this.callbacks.onFitBoard();
    this.close();
    this.callbacks.onToast(
      `Launched "${descriptor.name}" (${southRes.name} vs ${northRes.name} • Seed ${gen.seed}).`,
      "success"
    );
  }

  private renderForceCard(side: Side): string {
    const dzBadge = side === "south" ? "▼ SOUTH DZ" : "▲ NORTH DZ";
    const dzEdgeHint = side === "south" ? "Bottom Edge" : "Top Edge";
    const title = side === "south" ? "South Force (Teal)" : "North Force (Crimson)";
    const selectedKey = side === "south" ? this.southForceKey : this.northForceKey;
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
      const legalBadge = resolved.isCampaignRoster
        ? `<span class="msm-legal-pill campaign" title="Campaign Warband Roster (preserves exported campaign stats &amp; bypasses 800D/6G one-off caps)">★ Campaign Roster • ${
            resolved.campaignDucatRating ?? 0
          }D / ${resolved.campaignGloryRating ?? 0}G</span>`
        : resolved.isLegalV11
        ? `<span class="msm-legal-pill ok">✓ v1.1 One-Off Legal</span>`
        : `<span class="msm-legal-pill warn" title="${escapeHtml(
            resolved.violations.join(" | ")
          )}">⚠ ${resolved.violations.length} Loadout Note(s)</span>`;
      const unitPreview = resolved.profiles
        .map((p) => `[${escapeHtml(p.code)}] ${escapeHtml(p.unitTypeLabel ?? p.name)}`)
        .join(" • ");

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
              <span class="unscripted-pill">⚠ Unscripted in v0.1</span>
              <span>${resolved.unscriptedNoticeCount} campaign skill${
          resolved.unscriptedNoticeCount === 1 ? "/rule" : "s/rules"
        } skipped in v0.1 — base stats &amp; weapons active</span>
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

      statusHtml = `
        <div class="msm-force-status">
          <div class="msm-force-meta-row">
            <strong>${escapeHtml(resolved.summaryText)}</strong>
            ${legalBadge}
          </div>
          <div class="msm-force-units-preview">${unitPreview}</div>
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
      <div class="msm-force-card msm-force-${side}">
        <div class="msm-force-head">
          <div class="msm-force-title-wrap">
            <span class="dz-owner-badge side-${side}" title="${dzEdgeHint} Deployment Zone">${dzBadge}</span>
            <label class="field-label no-margin" for="msm-force-sel-${side}">${title}</label>
          </div>
          <div class="segmented-group msm-ctrl-seg" role="group" aria-label="${side} controller">
            <button type="button" class="seg-btn ${
              ctrl === "human" ? "active" : ""
            }" data-msm-ctrl="${side}:human" title="Human player controls ${dzBadge}">👤 Human</button>
            <button type="button" class="seg-btn ${
              ctrl === "ai" ? "active" : ""
            }" data-msm-ctrl="${side}:ai" title="Sparring AI Bot controls ${dzBadge}">🤖 AI Bot</button>
          </div>
        </div>
        <select id="msm-force-sel-${side}" class="field-input compact-select" data-msm-force-sel="${side}">
          ${opts
            .map(
              (o) =>
                `<option value="${escapeHtml(o.key)}" ${
                  o.key === selectedKey ? "selected" : ""
                }>${escapeHtml(o.label)}</option>`
            )
            .join("")}
        </select>
        <div class="msm-custom-actions">
          <button
            type="button"
            class="action-btn brass-btn compact-btn"
            data-msm-paste-clip="${side}"
            title="Read Trench Companion JSON directly from clipboard"
          >
            📋 Paste Clipboard JSON
          </button>
          <label class="action-btn secondary-btn compact-btn msm-file-lbl">
            📂 Load .json File
            <input type="file" class="hidden" accept=".json,application/json" data-msm-file="${side}" />
          </label>
          ${
            selectedKey === "custom_json" || showCustom
              ? `<button type="button" class="action-btn ghost-btn compact-btn" data-msm-toggle-ta="${side}">${
                  showCustom ? "Hide Box" : "Paste Box"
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
                  rows="4"
                  data-msm-custom-ta="${side}"
                  spellcheck="false"
                  placeholder='Paste Trench Companion warband JSON (Ctrl+V) for ${
                    side === "south" ? "South" : "North"
                  } Force...'
                >${escapeHtml(this.customJsonBySide[side])}</textarea>
                <div class="msm-custom-actions">
                  <button type="button" class="action-btn primary-btn compact-btn" data-msm-load-ta="${side}">
                    Load JSON
                  </button>
                  <span class="rs-micro-hint">Press <kbd>Ctrl+V</kbd> above to auto-load</span>
                </div>
              </div>
            `
            : ""
        }
        ${statusHtml}
      </div>
    `;
  }

  private render(): void {
    const gen = this.lastGeneratedPreview ?? this.recomputePreview();
    const audit = gen.audit;
    const scenarios = Object.values(SCENARIO_REGISTRY_V1_1);

    this.backdropEl.innerHTML = `
      <div class="modal-dialog msm-dialog">
        <div class="modal-drag-head draggable-handle">
          <div class="pop-head-title-row">
            <span class="drag-grip" aria-hidden="true">⠿</span>
            <div>
              <h3 id="msm-title">⚔ Match Setup &amp; Map Generator <span class="ruleset-badge msm-ver-badge">${APP_VERSION_BADGE_TEXT}</span></h3>
              <span class="rs-micro-hint">Rulebook v1.1 Golden Rules of Terrain (pp. 29–32) &amp; Scenario 1 Loop (pp. 77–79)</span>
            </div>
          </div>
          <div class="header-drag-actions">
            <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset window position">↺</button>
            <button type="button" id="msm-close" class="mini-btn" title="Close (Esc)">✕</button>
          </div>
        </div>

        <div class="msm-mode-tabs" role="tablist">
          <button
            type="button"
            class="msm-tab-btn ${
              this.launchMode === "scenario_match" ? "active" : ""
            }"
            data-msm-mode="scenario_match"
          >
            ⚔ Scenario Match (4-Turn Loop)
          </button>
          <button
            type="button"
            class="msm-tab-btn ${
              this.launchMode === "standalone_map" ? "active" : ""
            }"
            data-msm-mode="standalone_map"
          >
            🗺 Standalone Map Only (Sandbox)
          </button>
        </div>

        <div class="msm-grid">
          <div class="msm-field">
            <label class="field-label" for="msm-scenario">Scenario</label>
            ${
              this.launchMode === "scenario_match"
                ? `
                  <select id="msm-scenario" class="field-input compact-select">
                    ${scenarios
                      .map(
                        (s) =>
                          `<option value="${escapeHtml(s.id)}" ${
                            s.id === this.scenarioId ? "selected" : ""
                          }>${escapeHtml(s.name)} (v1.1 • ${
                            s.maxTurns
                          } Turns)</option>`
                      )
                      .join("")}
                  </select>
                `
                : `
                  <label class="checkbox-row msm-inline-chk">
                    <input type="checkbox" id="msm-sandbox-anchor" ${
                      this.anchorObjectivesInSandbox ? "checked" : ""
                    } />
                    <span>Anchor 5 Claim No Man's Land Objective Ruins</span>
                  </label>
                `
            }
          </div>

          <div class="msm-field">
            <label class="field-label" for="msm-board-size">Battlefield Size</label>
            <select id="msm-board-size" class="field-input compact-select">
              <option value="36" ${
                this.boardSize === 36 ? "selected" : ""
              }>36" × 36" (v1.1 Recommended Standard)</option>
              <option value="48" ${
                this.boardSize === 48 ? "selected" : ""
              }>48" × 48" (Grand Battle)</option>
            </select>
          </div>

          <div class="msm-field">
            <label class="field-label" for="msm-archetype">Battlefield Archetype (p. 32)</label>
            <select id="msm-archetype" class="field-input compact-select">
              <option value="no_mans_land" ${
                this.archetype === "no_mans_land" ? "selected" : ""
              }>No Man's Land (Ruins, Trenches, Smoke &amp; Hazards)</option>
              <option value="decimated_ruins" ${
                this.archetype === "decimated_ruins" ? "selected" : ""
              }>Decimated Ruins (6+ Ruins &amp; +3" Ramshackle Bridges)</option>
              <option value="trench_lines" ${
                this.archetype === "trench_lines" ? "selected" : ""
              }>Trench Lines (Edge-to-Edge Trench Network &amp; Revetments)</option>
            </select>
          </div>

          <div class="msm-field">
            <label class="field-label" for="msm-symmetry">Fairness / Symmetry Mode</label>
            <select id="msm-symmetry" class="field-input compact-select">
              <option value="rotational_180" ${
                this.symmetry === "rotational_180" ? "selected" : ""
              }>180° Rotational Symmetry (Tournament Default)</option>
              <option value="quasi_symmetric" ${
                this.symmetry === "quasi_symmetric" ? "selected" : ""
              }>Quasi-Symmetric (Mirrored Roles, Varied Prefabs)</option>
              <option value="asymmetric" ${
                this.symmetry === "asymmetric" ? "selected" : ""
              }>Asymmetric Organic (Non-Builder Chooses DZ)</option>
            </select>
          </div>
        </div>

        <div class="msm-seed-bar">
          <label class="field-label no-margin" for="msm-seed">Map Seed:</label>
          <input
            id="msm-seed"
            type="text"
            class="field-input msm-seed-input"
            value="${escapeHtml(this.seedInput)}"
            spellcheck="false"
          />
          <button type="button" id="msm-reroll-seed" class="action-btn secondary-btn compact-btn">
            🎲 Reroll Seed
          </button>
          <button type="button" id="msm-preview-board" class="action-btn ghost-btn compact-btn" title="Render this generated battlefield live on the canvas behind the dialog">
            👁 Preview on Board
          </button>
        </div>

        <div class="msm-audit-banner ${audit.passed ? "audit-ok" : "audit-warn"}">
          <div class="msm-audit-top">
            <strong>${
              audit.passed
                ? "✓ Golden Rules Verified"
                : "⚠ Partial Audit Fallback"
            }</strong>
            <span class="rs-micro-hint">${gen.terrain.length} pieces • ${
      audit.elapsedMs
    }ms (attempt ${audit.attemptsUsed})</span>
          </div>
          <div class="msm-audit-pills">
            <span class="msm-audit-pill">${
              audit.expectedObjectives > 0
                ? `☩ ${audit.saint60mmReachableObjectives}/${audit.expectedObjectives} Objectives 60mm-Reachable`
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
              audit.quotasMet ? "✓ p. 32 Quotas Met" : "⚠ Partial Quotas"
            }</span>
          </div>
        </div>

        ${
          this.launchMode === "scenario_match"
            ? `
              <div class="msm-ctrl-bar">
                <span class="rs-micro-hint">Match Mode:</span>
                <div class="segmented-group" role="group" aria-label="Quick Controller Presets">
                  <button type="button" class="seg-btn ${
                    this.controllers.south === "human" &&
                    this.controllers.north === "ai"
                      ? "active"
                      : ""
                  }" data-msm-ctrl-preset="human_ai">👤 vs 🤖 Sparring Bot</button>
                  <button type="button" class="seg-btn ${
                    this.controllers.south === "human" &&
                    this.controllers.north === "human"
                      ? "active"
                      : ""
                  }" data-msm-ctrl-preset="human_human">👤 vs 👤 Hotseat</button>
                  <button type="button" class="seg-btn ${
                    this.controllers.south === "ai" &&
                    this.controllers.north === "ai"
                      ? "active"
                      : ""
                  }" data-msm-ctrl-preset="ai_ai">🤖 vs 🤖 Bot Duel</button>
                </div>
              </div>
              <div class="msm-forces-grid">
                ${this.renderForceCard("south")}
                ${this.renderForceCard("north")}
              </div>
              <label class="checkbox-row msm-review-chk">
                <input type="checkbox" id="msm-terrain-review" ${
                  this.startInTerrainReview ? "checked" : ""
                } />
                <span>🛠 Review &amp; Tweak Terrain Manually Before DZ Roll-Off</span>
              </label>
            `
            : ""
        }

        <div class="modal-actions paste-modal-actions">
          <span class="rs-micro-hint">Undoable with <kbd>Ctrl+Z</kbd>. Blank Sandbox startup remains untouched.</span>
          <div class="modal-actions-right">
            <button type="button" id="msm-cancel" class="action-btn ghost-btn">Cancel</button>
            <button type="button" id="msm-launch" class="action-btn primary-btn">
              ${
                this.launchMode === "scenario_match"
                  ? "⚔ Launch Scenario Match"
                  : "🗺 Generate into Sandbox"
              }
            </button>
          </div>
        </div>
      </div>
    `;

    this.dragCtrl?.destroy();
    const dlg = this.backdropEl.querySelector<HTMLElement>(".msm-dialog");
    if (dlg) {
      this.dragCtrl = makeDraggable(dlg, ".modal-drag-head", { paddingPx: 12 });
    }

    this.bindEvents();
  }

  private bindEvents(): void {
    this.backdropEl
      .querySelector<HTMLButtonElement>("#msm-close")
      ?.addEventListener("click", () => this.close());
    this.backdropEl
      .querySelector<HTMLButtonElement>("#msm-cancel")
      ?.addEventListener("click", () => this.close());

    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-msm-mode]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          this.launchMode = btn.dataset.msmMode as SetupLaunchMode;
          this.recomputePreview();
          this.render();
        });
      });

    this.backdropEl
      .querySelector<HTMLSelectElement>("#msm-scenario")
      ?.addEventListener("change", (e) => {
        this.scenarioId = (e.target as HTMLSelectElement).value;
        this.recomputePreview();
        this.render();
      });

    this.backdropEl
      .querySelector<HTMLInputElement>("#msm-sandbox-anchor")
      ?.addEventListener("change", (e) => {
        this.anchorObjectivesInSandbox = (e.target as HTMLInputElement).checked;
        this.recomputePreview();
        this.render();
      });

    this.backdropEl
      .querySelector<HTMLSelectElement>("#msm-board-size")
      ?.addEventListener("change", (e) => {
        this.boardSize =
          Number((e.target as HTMLSelectElement).value) === 48 ? 48 : 36;
        this.recomputePreview();
        this.render();
      });

    this.backdropEl
      .querySelector<HTMLSelectElement>("#msm-archetype")
      ?.addEventListener("change", (e) => {
        this.archetype = (e.target as HTMLSelectElement)
          .value as BattlefieldArchetypeId;
        this.recomputePreview();
        this.render();
      });

    this.backdropEl
      .querySelector<HTMLSelectElement>("#msm-symmetry")
      ?.addEventListener("change", (e) => {
        this.symmetry = (e.target as HTMLSelectElement)
          .value as MatchSymmetryMode;
        this.recomputePreview();
        this.render();
      });

    this.backdropEl
      .querySelector<HTMLInputElement>("#msm-seed")
      ?.addEventListener("change", (e) => {
        this.seedInput = (e.target as HTMLInputElement).value.trim() || "101";
        this.recomputePreview();
        this.render();
      });

    this.backdropEl
      .querySelector<HTMLButtonElement>("#msm-reroll-seed")
      ?.addEventListener("click", () => {
        this.seedInput = String(Math.floor(100 + Math.random() * 99899));
        this.recomputePreview();
        this.render();
      });

    this.backdropEl
      .querySelector<HTMLButtonElement>("#msm-preview-board")
      ?.addEventListener("click", () => {
        this.applyLiveMapPreviewToSandboxBoard();
        this.render();
      });

    this.backdropEl
      .querySelectorAll<HTMLSelectElement>("[data-msm-force-sel]")
      .forEach((sel) => {
        sel.addEventListener("change", () => {
          const side = sel.dataset.msmForceSel as Side;
          if (side === "south") this.southForceKey = sel.value;
          else this.northForceKey = sel.value;
          this.clipboardStatusBySide[side] = null;
          if (sel.value === "custom_json") {
            this.customEditorOpenSide = side;
          } else if (this.customEditorOpenSide === side) {
            this.customEditorOpenSide = null;
          }
          this.render();
        });
      });

    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-msm-paste-clip]")
      .forEach((btn) => {
        btn.addEventListener("click", async () => {
          const side = btn.dataset.msmPasteClip as Side;
          const res = await attemptClipboardWarbandImport(
            this.store.getRuleset()
          );
          if (res.ok && res.rawJson && res.warband) {
            this.customJsonBySide[side] = res.rawJson;
            if (side === "south") this.southForceKey = "custom_json";
            else this.northForceKey = "custom_json";
            if (this.customEditorOpenSide === side) {
              this.customEditorOpenSide = null;
            }
            this.clipboardStatusBySide[side] = {
              tone: "ok",
              text:
                res.statusText ??
                `Loaded "${res.warband.warbandName}" • ${res.warband.models.length} models`,
            };
            this.render();
            this.callbacks.onToast(
              `${side === "south" ? "South" : "North"}: ${
                this.clipboardStatusBySide[side]!.text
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
          this.backdropEl
            .querySelector<HTMLTextAreaElement>(`[data-msm-custom-ta="${side}"]`)
            ?.focus();
        });
      });

    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-msm-toggle-ta]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.msmToggleTa as Side;
          this.customEditorOpenSide =
            this.customEditorOpenSide === side ? null : side;
          this.render();
        });
      });

    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-msm-load-ta]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.msmLoadTa as Side;
          const ta = this.backdropEl.querySelector<HTMLTextAreaElement>(
            `[data-msm-custom-ta="${side}"]`
          );
          if (ta) {
            this.customJsonBySide[side] = ta.value;
          }
          if (side === "south") this.southForceKey = "custom_json";
          else this.northForceKey = "custom_json";
          const parsed = parseTrenchCompanionWarband(
            this.customJsonBySide[side],
            this.store.getRuleset(),
            []
          );
          if (parsed.ok) {
            const wb = parsed.warband;
            const mw = wb.models.length === 1 ? "model" : "models";
            this.clipboardStatusBySide[side] = {
              tone: "ok",
              text: `Loaded "${wb.warbandName}" • ${wb.models.length} ${mw}`,
            };
            this.customEditorOpenSide = null;
          } else {
            this.clipboardStatusBySide[side] = {
              tone: "warn",
              text: parsed.error,
            };
          }
          this.render();
        });
      });

    this.backdropEl
      .querySelectorAll<HTMLTextAreaElement>("[data-msm-custom-ta]")
      .forEach((ta) => {
        ta.addEventListener("input", () => {
          const side = ta.dataset.msmCustomTa as Side;
          this.customJsonBySide[side] = ta.value;
        });
        ta.addEventListener("paste", () => {
          const side = ta.dataset.msmCustomTa as Side;
          window.setTimeout(() => {
            this.customJsonBySide[side] = ta.value;
            if (!ta.value.trim()) return;
            const parsed = parseTrenchCompanionWarband(
              ta.value,
              this.store.getRuleset(),
              []
            );
            if (parsed.ok) {
              const wb = parsed.warband;
              const mw = wb.models.length === 1 ? "model" : "models";
              this.clipboardStatusBySide[side] = {
                tone: "ok",
                text: `Loaded "${wb.warbandName}" • ${wb.models.length} ${mw}`,
              };
              this.customEditorOpenSide = null;
              this.render();
            }
          }, 0);
        });
        ta.addEventListener("change", () => this.render());
      });

    this.backdropEl
      .querySelectorAll<HTMLInputElement>("[data-msm-file]")
      .forEach((inp) => {
        inp.addEventListener("change", async () => {
          const side = inp.dataset.msmFile as Side;
          const file = inp.files?.[0];
          if (!file) return;
          const text = (await file.text()).replace(/^\uFEFF/, "");
          this.customJsonBySide[side] = text;
          if (side === "south") this.southForceKey = "custom_json";
          else this.northForceKey = "custom_json";
          const parsed = parseTrenchCompanionWarband(
            text,
            this.store.getRuleset(),
            []
          );
          if (parsed.ok) {
            const wb = parsed.warband;
            const mw = wb.models.length === 1 ? "model" : "models";
            this.clipboardStatusBySide[side] = {
              tone: "ok",
              text: `Loaded "${wb.warbandName}" • ${wb.models.length} ${mw}`,
            };
            this.customEditorOpenSide = null;
          } else {
            this.clipboardStatusBySide[side] = {
              tone: "warn",
              text: parsed.error,
            };
            this.customEditorOpenSide = side;
          }
          this.render();
        });
      });

    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-msm-ctrl]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [sideStr, kindStr] = (btn.dataset.msmCtrl ?? "").split(":");
          if (
            (sideStr === "south" || sideStr === "north") &&
            (kindStr === "human" || kindStr === "ai")
          ) {
            this.controllers[sideStr] = kindStr;
            this.render();
          }
        });
      });

    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-msm-ctrl-preset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const preset = btn.dataset.msmCtrlPreset;
          if (preset === "human_ai") {
            this.controllers = { south: "human", north: "ai" };
          } else if (preset === "human_human") {
            this.controllers = { south: "human", north: "human" };
          } else if (preset === "ai_ai") {
            this.controllers = { south: "ai", north: "ai" };
          }
          this.render();
        });
      });

    this.backdropEl
      .querySelector<HTMLInputElement>("#msm-terrain-review")
      ?.addEventListener("change", (e) => {
        this.startInTerrainReview = (e.target as HTMLInputElement).checked;
      });

    this.backdropEl
      .querySelector<HTMLButtonElement>("#msm-launch")
      ?.addEventListener("click", () => this.handleLaunch());
  }
}
