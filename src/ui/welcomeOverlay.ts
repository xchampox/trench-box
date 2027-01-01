import { getTerrainFloorAtPoint, roundCoord } from "../engine/geometry";
import { getAwaitingSide, initializeScenarioMatch } from "../engine/matchLoop";
import { createBlankMatchState, type EngineStore } from "../engine/state";
import type { MatchPhase, MatchState, Side } from "../engine/types";
import {
  APP_VERSION_BADGE_TEXT,
  applyMatchAction,
  chooseNextMatchAction,
  generateVerifiedBattlefield,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  PROVING_GROUND_BENCHES,
} from "../rulesets/v1_0";
import {
  generateFreshBrowserSeed,
  parseExplicitUrlSeedParam,
} from "./benchTourBar";

export interface BeforeInstallPromptEventLike extends Event {
  prompt: () => Promise<void> | void;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
}

/**
 * Returns `true` when running inside an installed standalone PWA window.
 * Safe in headless Node tests (never throws when `window`/`matchMedia` is absent).
 */
export function isStandalonePwaDisplayMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches
    ) {
      return true;
    }
    const nav = window.navigator as { standalone?: boolean } | undefined;
    if (nav && nav.standalone === true) {
      return true;
    }
  } catch {
    // Ignore stub/non-browser environments
  }
  return false;
}

export const WELCOME_HUD_CALLOUTS = {
  left: "← Left: Terrain, Turn & 2.5D LoS",
  bottom: "↓ Bottom: Move, Actions & Dice",
  right: "Right: Unit Datasheet & Combat Log →",
} as const;

export interface WelcomeLaunchCardSpec {
  id: "instant_clash" | "warband_import" | "match_setup" | "bench_picker";
  title: string;
  subtitle: string;
  badge: string;
  tone: "gold" | "teal" | "slate" | "violet";
}

export interface ProvingGroundBenchSummary {
  benchCount: number;
  stepCount: number;
  groupCount: number;
  scenarioBenchCount: number;
  scenarioStepCount: number;
  mechanicsBenchCount: number;
  mechanicsStepCount: number;
  title: string;
  subtitle: string;
  badge: string;
}

export function countProvingGroundSubfactionGroups(
  tourSteps: readonly unknown[]
): number {
  let count = 0;
  let prev: string | null = null;
  for (const raw of tourSteps) {
    const group =
      raw &&
      typeof raw === "object" &&
      "subfactionGroup" in raw &&
      typeof (raw as { subfactionGroup?: unknown }).subfactionGroup === "string"
        ? (raw as { subfactionGroup: string }).subfactionGroup.trim()
        : "";
    if (!group) continue;
    if (group !== prev) {
      count += 1;
      prev = group;
    }
  }
  return count;
}

export function formatProvingGroundBenchSummary(
  benches: ReadonlyArray<{
    benchCategory?: "faction" | "scenarios" | "showcase" | "mechanics";
    tourSteps: readonly unknown[];
  }> = PROVING_GROUND_BENCHES
): ProvingGroundBenchSummary {
  const factionBenches = benches.filter(
    (bench) => !bench.benchCategory || bench.benchCategory === "faction"
  );
  const scenarioBenches = benches.filter(
    (bench) => bench.benchCategory === "scenarios"
  );
  const mechanicsBenches = benches.filter(
    (bench) => bench.benchCategory === "mechanics"
  );
  const benchCount = factionBenches.length;
  const stepCount = factionBenches.reduce(
    (sum, bench) => sum + bench.tourSteps.length,
    0
  );
  const groupCount = factionBenches.reduce(
    (sum, bench) => sum + countProvingGroundSubfactionGroups(bench.tourSteps),
    0
  );
  const scenarioBenchCount = scenarioBenches.length;
  const scenarioStepCount = scenarioBenches.reduce(
    (sum, bench) => sum + bench.tourSteps.length,
    0
  );
  const mechanicsBenchCount = mechanicsBenches.length;
  const mechanicsStepCount = mechanicsBenches.reduce(
    (sum, bench) => sum + bench.tourSteps.length,
    0
  );
  const benchWord = benchCount === 1 ? "Bench" : "Benches";
  const stepWord = stepCount === 1 ? "Step" : "Steps";
  const groupSuffix =
    groupCount > 0 ? ` across ${groupCount} subfaction groups` : "";
  return {
    benchCount,
    stepCount,
    groupCount,
    scenarioBenchCount,
    scenarioStepCount,
    mechanicsBenchCount,
    mechanicsStepCount,
    title: `🧪 Guided Mechanics Tours (${benchCount} ${benchWord})`,
    subtitle: `Step through ${stepCount} interactive 2-beat rules demos${groupSuffix} covering 2.5D movement, spells, retreats, and faction kits.`,
    badge: `${benchCount} ${benchWord} • ${stepCount} ${stepWord}`,
  };
}

const DYNAMIC_BENCH_SUMMARY = formatProvingGroundBenchSummary(PROVING_GROUND_BENCHES);

export const WELCOME_LAUNCH_CARDS: readonly WelcomeLaunchCardSpec[] = [
  {
    id: "instant_clash",
    title: "⚡ Instant Clash (800D vs Sparring Bot)",
    subtitle:
      "Jump straight into Turn 1 Activation 1 with auto-deployed 800D presets (Human South vs Sparring Bot North).",
    badge: "1-Click Play",
    tone: "gold",
  },
  {
    id: "warband_import",
    title: "📋 Paste Trench Companion Warband",
    subtitle:
      "Import a Trench Companion .json export from clipboard or file into the pre-deploy checklist.",
    badge: "JSON / Clipboard",
    tone: "teal",
  },
  {
    id: "match_setup",
    title: "⚔ New Scenario Match",
    subtitle:
      "Jump onto a live Terrain Review board — tune scenario, archetype, seed, presets, or paste warband JSON in the Left Dock.",
    badge: "Live Setup",
    tone: "slate",
  },
  {
    id: "bench_picker",
    title: DYNAMIC_BENCH_SUMMARY.title,
    subtitle: DYNAMIC_BENCH_SUMMARY.subtitle,
    badge: DYNAMIC_BENCH_SUMMARY.badge,
    tone: "violet",
  },
];

export const DEFAULT_INSTANT_CLASH_SOUTH_PRESET = "new_antioch_800";
export const DEFAULT_INSTANT_CLASH_NORTH_PRESET = "heretic_legion_800";

export interface InstantClashDemoOptions {
  /** Optional deterministic seed; falls back to `&seed=<n>` URL param or fresh browser entropy. */
  seed?: number | null;
  southPresetId?: string;
  northPresetId?: string;
  deterministicIds?: boolean;
}

export interface InstantClashDemoResult {
  ok: boolean;
  seed: number;
  southRosterName: string;
  northRosterName: string;
  deployedUnitCount: number;
  undeployedActiveCount: number;
  firstSide: Side;
  phase: MatchPhase | null;
  turn: number;
  reason?: string;
}

/**
 * Returns `true` when `?demo=1` is present in the URL search string and `?bench=` is NOT set.
 */
export function shouldAutoLaunchInstantClashFromUrl(search?: string): boolean {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== "undefined" && window.location
      ? window.location.search
      : "";
  if (!rawSearch) return false;
  const params = new URLSearchParams(rawSearch);
  if (params.get("bench")) return false;
  const demo = params.get("demo")?.trim().toLowerCase();
  return demo === "1" || demo === "true";
}

/**
 * Pure visibility predicate for `WelcomeOverlay`:
 * Visible only over completely empty boards (`0` units, `0` terrain, `matchConfig == null`)
 * when not dismissed for the current session.
 */
export function shouldShowWelcomeOverlay(
  state: MatchState,
  dismissedForSession: boolean
): boolean {
  if (dismissedForSession) return false;
  return (
    Object.keys(state.units).length === 0 &&
    state.terrain.length === 0 &&
    (state.matchConfig ?? null) === null
  );
}

/**
 * Pure, testable `?demo=1` / `⚡ Instant Clash (800D vs Sparring Bot)` launcher:
 * - Instantiates validated 800D starter presets (Human South vs Sparring Bot North)
 * - Generates a verified 36"×36" `no_mans_land` battlefield (`rotational_180`)
 * - Skips `terrain_review`, `deployment_rolloff`, and manual click-deployment
 * - Auto-deploys all Stage 1 (non-Infiltrators) and Stage 2 (`INFILTRATOR` `+6"`) models
 *   legally using existing `tacticalAi` / `matchActions` rules (16" anti-Infiltrator bubbles,
 *   `0.00"` DZ rim clamp, `-2"` sunken trench floor checks)
 * - Resolves Turn 1 Initiative straight into Turn 1 Activation 1 (`phase === "activation"`)
 *   and commits the state to `store` in a single clean snapshot.
 */
export function launchInstantClashDemo(
  store: EngineStore,
  opts?: InstantClashDemoOptions
): InstantClashDemoResult {
  const ruleset = store.getRuleset();
  const urlSeed = parseExplicitUrlSeedParam();
  let seed: number;
  if (
    opts?.seed !== null &&
    opts?.seed !== undefined &&
    Number.isFinite(opts.seed)
  ) {
    seed = (Math.trunc(opts.seed) >>> 0) || 1;
  } else if (urlSeed !== null) {
    seed = urlSeed;
  } else {
    seed = generateFreshBrowserSeed();
  }

  const southPresetId =
    opts?.southPresetId ?? DEFAULT_INSTANT_CLASH_SOUTH_PRESET;
  const northPresetId =
    opts?.northPresetId ?? DEFAULT_INSTANT_CLASH_NORTH_PRESET;
  const deterministicIds = opts?.deterministicIds ?? true;

  const southBuilt = instantiateStarterWarbandPreset(
    ruleset,
    southPresetId,
    "south",
    { deterministicIds }
  );
  const northBuilt = instantiateStarterWarbandPreset(
    ruleset,
    northPresetId,
    "north",
    { deterministicIds }
  );

  const descriptor = getScenarioDescriptor("claim_no_mans_land");
  const gen = generateVerifiedBattlefield({
    board: { width: 36, height: 36 },
    archetype: "no_mans_land",
    symmetry: "rotational_180",
    seed,
    anchorClaimNoMansLandObjectives: true,
    ruleset,
  });

  let working = createBlankMatchState(ruleset);
  initializeScenarioMatch(working, ruleset, descriptor, {
    board: { width: gen.board.width, height: gen.board.height },
    matchConfig: {
      scenarioId: descriptor.id,
      scenarioName: descriptor.name,
      seed: gen.seed,
      archetype: gen.archetype,
      symmetry: gen.symmetry,
      controllers: {
        south: "human",
        north: "ai",
      },
    },
    terrain: gen.terrain,
    deploymentZones: gen.deploymentZones,
    scenarioMarkers: gen.scenarioMarkers,
    southRoster: {
      name: southBuilt.name,
      faction: southBuilt.faction,
      profiles: southBuilt.profiles,
    },
    northRoster: {
      name: northBuilt.name,
      faction: northBuilt.faction,
      profiles: northBuilt.profiles,
    },
    startInTerrainReview: false,
  });

  // Skip terrain_review / deployment_rolloff straight into deployment
  if (working.scenarioState?.phase === "terrain_review") {
    const side = getAwaitingSide(working, ruleset) ?? "south";
    const res = applyMatchAction(
      working,
      { type: "lock_terrain", side },
      ruleset,
      descriptor
    );
    if (!res.ok) {
      return {
        ok: false,
        seed: gen.seed,
        southRosterName: southBuilt.name,
        northRosterName: northBuilt.name,
        deployedUnitCount: 0,
        undeployedActiveCount:
          southBuilt.profiles.length + northBuilt.profiles.length,
        firstSide: "south",
        phase: working.scenarioState?.phase ?? null,
        turn: working.turn,
        reason: res.reason,
      };
    }
    working = res.state;
  }

  if (working.scenarioState?.phase === "deployment_rolloff") {
    const side = getAwaitingSide(working, ruleset) ?? "south";
    const res = applyMatchAction(
      working,
      { type: "resolve_dz_choice", side, swapSides: false },
      ruleset,
      descriptor
    );
    if (!res.ok) {
      return {
        ok: false,
        seed: gen.seed,
        southRosterName: southBuilt.name,
        northRosterName: northBuilt.name,
        deployedUnitCount: 0,
        undeployedActiveCount:
          southBuilt.profiles.length + northBuilt.profiles.length,
        firstSide: "south",
        phase: working.scenarioState?.phase ?? null,
        turn: working.turn,
        reason: res.reason,
      };
    }
    working = res.state;
  }

  // Auto-deploy all Stage 1 (non-Infiltrator) + Stage 2 (INFILTRATOR) models for both sides
  let deployGuard = 0;
  while (working.scenarioState?.phase === "deployment" && deployGuard < 96) {
    deployGuard += 1;
    const awaiting = getAwaitingSide(working, ruleset);
    if (!awaiting) break;
    const decision = chooseNextMatchAction(working, awaiting, {
      ruleset,
      descriptor,
    });
    const res = applyMatchAction(working, decision.packet, ruleset, descriptor);
    if (res.ok) {
      working = res.state;
      continue;
    }
    // Fallback if a specific tacticalAi candidate was blocked (e.g. 16" anti-Infiltrator bubble):
    const fallback = applyMatchAction(
      working,
      { type: "auto_deploy_remaining", side: awaiting },
      ruleset,
      descriptor
    );
    if (!fallback.ok) {
      return {
        ok: false,
        seed: gen.seed,
        southRosterName: southBuilt.name,
        northRosterName: northBuilt.name,
        deployedUnitCount: Object.keys(working.units).length,
        undeployedActiveCount:
          southBuilt.profiles.length +
          northBuilt.profiles.length -
          Object.keys(working.units).length,
        firstSide: "south",
        phase: working.scenarioState?.phase ?? null,
        turn: working.turn,
        reason: fallback.reason,
      };
    }
    working = fallback.state;
  }

  // Ensure every auto-deployed unit rests on the true walkable terrain surface elevation Z at (x, y)
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  for (const unit of Object.values(working.units)) {
    const surfaceZ = roundCoord(
      getTerrainFloorAtPoint({ x: unit.x, y: unit.y }, working.terrain, impassableTag)
    );
    if (Math.abs(unit.z - surfaceZ) > 1e-3) {
      unit.z = surfaceZ;
    }
  }

  // Resolve Turn 1 Initiative straight into Turn 1 Activation 1 (`phase === "activation"`)
  let initGuard = 0;
  while (working.scenarioState?.phase === "initiative" && initGuard < 8) {
    initGuard += 1;
    const awaiting = getAwaitingSide(working, ruleset) ?? "south";
    const decision = chooseNextMatchAction(working, awaiting, {
      ruleset,
      descriptor,
    });
    const res = applyMatchAction(working, decision.packet, ruleset, descriptor);
    if (!res.ok) {
      return {
        ok: false,
        seed: gen.seed,
        southRosterName: southBuilt.name,
        northRosterName: northBuilt.name,
        deployedUnitCount: Object.keys(working.units).length,
        undeployedActiveCount:
          southBuilt.profiles.length +
          northBuilt.profiles.length -
          Object.keys(working.units).length,
        firstSide: getAwaitingSide(working, ruleset) ?? working.activeSide ?? "south",
        phase: working.scenarioState?.phase ?? null,
        turn: working.turn,
        reason: res.reason,
      };
    }
    working = res.state;
  }

  const totalRosterCount =
    working.rosters.south.profiles.length +
    working.rosters.north.profiles.length;
  const deployedUnitCount = Object.keys(working.units).length;
  const undeployedActiveCount = Math.max(0, totalRosterCount - deployedUnitCount);
  const firstSide: Side =
    getAwaitingSide(working, ruleset) ?? working.activeSide ?? "south";

  store.clearCanvasPickMode();
  store.clearCombatTargeting();
  store.replaceMatchState(working);
  store.setRefereeOverride(false);

  return {
    ok:
      working.scenarioState?.phase === "activation" &&
      working.turn === 1 &&
      undeployedActiveCount === 0,
    seed: gen.seed,
    southRosterName: southBuilt.name,
    northRosterName: northBuilt.name,
    deployedUnitCount,
    undeployedActiveCount,
    firstSide,
    phase: working.scenarioState?.phase ?? null,
    turn: working.turn,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface WelcomeOverlayCallbacks {
  onLaunchInstantClash: () => void;
  onLaunchShowcase?: () => void;
  onOpenWarbandImport: () => void;
  onOpenMatchSetup: () => void;
  onLoadProvingGroundBench: (benchId: string) => void;
  onOpenQuickStartGuide: (tabIndex?: number) => void;
  onDismissToSandbox: () => void;
}

/**
 * Pure `src/ui/` center-canvas translucent launchpad rendered over empty boards
 * (`units.length === 0 && terrain.length === 0 && matchConfig == null`).
 * Keeps all dismissal/picker/PWA prompt state inside `src/ui/` (zero `MatchState` fields).
 */
export class WelcomeOverlay {
  private readonly rootEl: HTMLDivElement;
  private readonly store: EngineStore;
  private readonly callbacks: WelcomeOverlayCallbacks;
  private readonly benchPickerEl: HTMLDivElement;
  private readonly benchCardBtn: HTMLButtonElement;
  private readonly installBtn: HTMLButtonElement;
  private readonly installHintEl: HTMLSpanElement;

  private dismissedForSession = false;
  private benchPickerOpen = false;
  private deferredInstallPrompt: BeforeInstallPromptEventLike | null = null;
  private appInstalled = false;

  constructor(
    stageEl: HTMLElement,
    store: EngineStore,
    callbacks: WelcomeOverlayCallbacks
  ) {
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "welcome-overlay";
    this.rootEl.className = "wo-overlay";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Trench Box Welcome Launchpad");
    this.rootEl.innerHTML = this.buildMarkup();

    stageEl.appendChild(this.rootEl);

    this.benchPickerEl =
      this.rootEl.querySelector<HTMLDivElement>("#wo-bench-picker")!;
    this.benchCardBtn = this.rootEl.querySelector<HTMLButtonElement>(
      '[data-wo-action="bench_picker"]'
    )!;
    this.installBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#wo-install-pwa")!;
    this.installHintEl = this.rootEl.querySelector<HTMLSpanElement>(
      "#wo-install-pwa-hint"
    )!;

    // Prevent canvas drag/zoom behind the launchpad card
    const cardEl = this.rootEl.querySelector<HTMLElement>(".wo-card");
    cardEl?.addEventListener("pointerdown", (e) => e.stopPropagation());
    cardEl?.addEventListener(
      "wheel",
      (e) => {
        e.stopPropagation();
      },
      { passive: true }
    );

    this.rootEl
      .querySelector<HTMLButtonElement>('[data-wo-action="instant_clash"]')
      ?.addEventListener("click", () => {
        this.callbacks.onLaunchInstantClash();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>('[data-wo-action="warband_import"]')
      ?.addEventListener("click", () => {
        this.callbacks.onOpenWarbandImport();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>('[data-wo-action="match_setup"]')
      ?.addEventListener("click", () => {
        this.callbacks.onOpenMatchSetup();
      });

    this.benchCardBtn.addEventListener("click", () => {
      this.setBenchPickerOpen(!this.benchPickerOpen);
    });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-wo-bench-id]")
      .forEach((btn) => {
        const benchId = btn.dataset.woBenchId;
        if (!benchId) return;
        btn.addEventListener("click", () => {
          this.setBenchPickerOpen(false);
          this.callbacks.onLoadProvingGroundBench(benchId);
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#wo-watch-showcase")
      ?.addEventListener("click", () => {
        if (this.callbacks.onLaunchShowcase) {
          this.callbacks.onLaunchShowcase();
        } else {
          this.callbacks.onLoadProvingGroundBench("fx_showcase");
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#wo-open-guide")
      ?.addEventListener("click", () => {
        this.callbacks.onOpenQuickStartGuide(0);
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#wo-dismiss-sandbox")
      ?.addEventListener("click", () => {
        this.dismissForSession();
        this.callbacks.onDismissToSandbox();
      });

    this.installBtn.addEventListener("click", () => {
      void this.triggerInstallPrompt();
    });

    this.appInstalled = isStandalonePwaDisplayMode();

    if (typeof window !== "undefined") {
      window.addEventListener("beforeinstallprompt", (ev) => {
        if (typeof ev.preventDefault === "function") {
          ev.preventDefault();
        }
        this.appInstalled = false;
        this.setDeferredInstallPrompt(ev as BeforeInstallPromptEventLike);
      });
      window.addEventListener("appinstalled", () => {
        this.appInstalled = true;
        this.setDeferredInstallPrompt(null);
      });
    }

    this.syncInstallButton();
    this.syncVisibility();
    this.store.subscribe(() => this.syncVisibility());
  }

  getRootElement(): HTMLDivElement {
    return this.rootEl;
  }

  isVisible(): boolean {
    return !this.rootEl.classList.contains("hidden");
  }

  isDismissedForSession(): boolean {
    return this.dismissedForSession;
  }

  isBenchPickerOpen(): boolean {
    return this.benchPickerOpen;
  }

  setBenchPickerOpen(open: boolean): void {
    this.benchPickerOpen = open;
    this.benchPickerEl.classList.toggle("hidden", !open);
    this.benchCardBtn.classList.toggle("is-expanded", open);
    this.benchCardBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  dismissForSession(): void {
    this.dismissedForSession = true;
    this.setBenchPickerOpen(false);
    this.syncVisibility();
  }

  reopen(): void {
    this.dismissedForSession = false;
    this.syncVisibility();
  }

  isAppInstalled(): boolean {
    return this.appInstalled;
  }

  setDeferredInstallPrompt(promptEvent: BeforeInstallPromptEventLike | null): void {
    this.deferredInstallPrompt = promptEvent;
    this.syncInstallButton();
  }

  async triggerInstallPrompt(): Promise<boolean> {
    if (!this.deferredInstallPrompt) return false;
    const promptEv = this.deferredInstallPrompt;
    this.deferredInstallPrompt = null;
    this.syncInstallButton();
    try {
      await promptEv.prompt();
      const choice = await promptEv.userChoice;
      if (choice?.outcome === "accepted") {
        this.appInstalled = true;
        this.syncInstallButton();
      }
      return true;
    } catch {
      return false;
    }
  }

  syncVisibility(): void {
    const visible = shouldShowWelcomeOverlay(
      this.store.getState(),
      this.dismissedForSession
    );
    this.rootEl.classList.toggle("hidden", !visible);
    if (!visible && this.benchPickerOpen) {
      this.setBenchPickerOpen(false);
    }
  }

  private syncInstallButton(): void {
    if (this.appInstalled) {
      this.installBtn.classList.add("hidden");
      this.installBtn.disabled = true;
      this.installBtn.setAttribute("aria-disabled", "true");
      this.installBtn.classList.remove("is-available");
      this.installBtn.title = "Trench Box is installed as a Desktop App";
      this.installHintEl.textContent = "Installed";
      return;
    }
    this.installBtn.classList.remove("hidden");
    const hasPrompt = Boolean(this.deferredInstallPrompt);
    this.installBtn.disabled = !hasPrompt;
    this.installBtn.setAttribute("aria-disabled", hasPrompt ? "false" : "true");
    this.installBtn.classList.toggle("is-available", hasPrompt);
    this.installBtn.title = hasPrompt
      ? "Install Trench Box as a local Desktop App"
      : "Offline-ready PWA — install from your browser menu when supported";
    this.installHintEl.textContent = hasPrompt
      ? "Ready"
      : "Offline PWA";
  }

  private buildMarkup(): string {
    const benchSummary = formatProvingGroundBenchSummary(PROVING_GROUND_BENCHES);

    const cardsHtml = WELCOME_LAUNCH_CARDS.map((card) => {
      const titleText =
        card.id === "bench_picker" ? benchSummary.title : card.title;
      const subtitleText =
        card.id === "bench_picker" ? benchSummary.subtitle : card.subtitle;
      const badgeText =
        card.id === "bench_picker" ? benchSummary.badge : card.badge;
      const ariaExtra =
        card.id === "bench_picker"
          ? ' aria-expanded="false" aria-controls="wo-bench-picker"'
          : "";
      return `
        <button
          type="button"
          class="wo-launch-card tone-${card.tone}"
          data-wo-action="${card.id}"${ariaExtra}
        >
          <div class="wo-launch-head">
            <span class="wo-launch-title">${escapeHtml(titleText)}</span>
            <span class="wo-launch-badge">${escapeHtml(badgeText)}</span>
          </div>
          <span class="wo-launch-sub">${escapeHtml(subtitleText)}</span>
        </button>
      `;
    }).join("");

    const renderBenchRow = (
      bench: (typeof PROVING_GROUND_BENCHES)[number]
    ): string => {
      const isScenarios = bench.benchCategory === "scenarios";
      const isShowcase = bench.benchCategory === "showcase";
      const isMechanics = bench.benchCategory === "mechanics";
      const groupCount = countProvingGroundSubfactionGroups(bench.tourSteps);
      const pillLabel = isShowcase
        ? `${bench.tourSteps.length} deterministic takes`
        : isScenarios
        ? `${groupCount}/12 scenarios • ${bench.tourSteps.length} steps`
        : isMechanics
        ? `${groupCount} pillars • ${bench.tourSteps.length} steps`
        : groupCount > 0
        ? `${groupCount} groups • ${bench.tourSteps.length} steps`
        : `${bench.tourSteps.length} steps`;
      return `
        <button
          type="button"
          class="wo-bench-row${isScenarios ? " is-scenarios" : ""}${
        isShowcase ? " is-showcase" : ""
      }${isMechanics ? " is-scenarios" : ""}"
          data-wo-bench-id="${escapeHtml(bench.id)}"
          title="${escapeHtml(bench.subtitle)}"
        >
          <span class="wo-bench-row-main">
            <span class="wo-bench-row-title">${escapeHtml(bench.title)}</span>
            <code class="wo-bench-row-id">?bench=${escapeHtml(bench.id)}</code>
          </span>
          <span class="wo-bench-step-pill">${escapeHtml(pillLabel)}</span>
        </button>
      `;
    };

    const showcaseBenches = PROVING_GROUND_BENCHES.filter(
      (b) => b.benchCategory === "showcase"
    );
    const mechanicsBenches = PROVING_GROUND_BENCHES.filter(
      (b) => b.benchCategory === "mechanics"
    );
    const scenarioBenches = PROVING_GROUND_BENCHES.filter(
      (b) => b.benchCategory === "scenarios"
    );
    const factionBenches = PROVING_GROUND_BENCHES.filter(
      (b) => !b.benchCategory || b.benchCategory === "faction"
    );

    const showcaseSectionHtml =
      showcaseBenches.length > 0
        ? `
          <div class="wo-bench-section-head">
            <span>Tactical FX Reel</span>
            <span class="wo-bench-category-badge">Deterministic Showcase</span>
          </div>
          ${showcaseBenches.map(renderBenchRow).join("")}
        `
        : "";

    const mechanicsSectionHtml =
      mechanicsBenches.length > 0
        ? `
          <div class="wo-bench-section-head">
            <span>v0.2 Tactical Mechanics</span>
            <span class="wo-bench-category-badge">12 Stations • M8A–M8B</span>
          </div>
          ${mechanicsBenches.map(renderBenchRow).join("")}
        `
        : "";

    const scenarioSectionHtml =
      scenarioBenches.length > 0
        ? `
          <div class="wo-bench-section-head">
            <span>Core Rules &amp; Scenarios</span>
            <span class="wo-bench-category-badge">8/12 Scenarios Bench</span>
          </div>
          ${scenarioBenches.map(renderBenchRow).join("")}
        `
        : "";

    const factionSectionHtml = `
      <div class="wo-bench-section-head">
        <span>Faction Compendium</span>
        <span class="wo-bench-category-badge">${benchSummary.benchCount} Benches • ${benchSummary.groupCount} Groups</span>
      </div>
      ${factionBenches.map(renderBenchRow).join("")}
    `;

    const benchRowsHtml = `${showcaseSectionHtml}${mechanicsSectionHtml}${scenarioSectionHtml}${factionSectionHtml}`;

    return `
      <div class="wo-stage-frame">
        <div class="wo-callout-pill wo-callout-left" data-wo-callout="left">
          ${escapeHtml(WELCOME_HUD_CALLOUTS.left)}
        </div>

        <section class="wo-card" aria-labelledby="wo-heading">
          <header class="wo-header">
            <div class="wo-brand-row">
              <span class="wo-brand-mark" aria-hidden="true">☩</span>
              <h2 id="wo-heading" class="wo-title">TRENCH BOX</h2>
              <span class="wo-version-pill">${escapeHtml(APP_VERSION_BADGE_TEXT)}</span>
            </div>
            <p class="wo-subtitle">
              Local 2.5D Trench Crusade tabletop sandbox with rules-verified LoS, elevation, and a step-by-step Sparring Bot.
            </p>
          </header>

          <div class="wo-grid" role="group" aria-label="Quick Launch Modes">
            ${cardsHtml}
          </div>

          <div id="wo-bench-picker" class="wo-bench-picker hidden" role="region" aria-label="Proving Ground Mechanics Tours">
            <div class="wo-bench-picker-head">
              <strong>🧪 Proving Grounds — Select a Guided Tour</strong>
              <span class="wo-bench-total-pill">${benchSummary.stepCount} total steps</span>
            </div>
            <div class="wo-bench-list">
              ${benchRowsHtml}
            </div>
          </div>

          <footer class="wo-footer">
            <div class="wo-footer-left">
              <button type="button" id="wo-watch-showcase" class="action-btn secondary-btn compact-btn" title="Watch the hands-free 8-take 2.5D &amp; Grimdark FX Showcase Reel (?showcase=1)">
                🎬 Watch Tactical Showcase
              </button>
              <button type="button" id="wo-open-guide" class="action-btn secondary-btn compact-btn">
                📖 60-Second Starter Guide (?)
              </button>
              <button type="button" id="wo-dismiss-sandbox" class="action-btn ghost-btn compact-btn">
                🧱 Dismiss to Blank Sandbox
              </button>
            </div>
            <div class="wo-footer-right">
              <button
                type="button"
                id="wo-install-pwa"
                class="wo-install-btn"
                disabled
                aria-disabled="true"
                title="Offline-ready PWA — install from your browser menu when supported"
              >
                <span>⬇ Install Desktop App</span>
                <span id="wo-install-pwa-hint" class="wo-install-hint">Offline PWA</span>
              </button>
            </div>
          </footer>
        </section>

        <div class="wo-callout-pill wo-callout-right" data-wo-callout="right">
          ${escapeHtml(WELCOME_HUD_CALLOUTS.right)}
        </div>

        <div class="wo-callout-pill wo-callout-bottom" data-wo-callout="bottom">
          ${escapeHtml(WELCOME_HUD_CALLOUTS.bottom)}
        </div>
      </div>
    `;
  }
}

/**
 * Compact, session-dismissible sub-`768px` viewport notice mounted in `.app-shell`.
 * Hidden on `>= 768px` viewports via CSS media query (`0` desktop/laptop layout impact).
 */
export class ViewportBanner {
  private readonly rootEl: HTMLDivElement;
  private dismissed = false;

  constructor(hostEl: HTMLElement) {
    this.rootEl = document.createElement("div");
    this.rootEl.id = "mobile-viewport-banner";
    this.rootEl.className = "tb-mobile-viewport-banner";
    this.rootEl.setAttribute("role", "status");
    this.rootEl.setAttribute("aria-live", "polite");
    this.rootEl.innerHTML = `
      <div class="tb-mobile-banner-copy">
        <strong>💻 Desktop / Laptop Recommended</strong>
        <span>Trench Box is built for pointer + keyboard play. You can dismiss this notice to browse.</span>
      </div>
      <button type="button" id="mobile-viewport-banner-dismiss" class="mini-btn tb-mobile-banner-dismiss" title="Dismiss for this session">
        ✕ Dismiss
      </button>
    `;

    hostEl.appendChild(this.rootEl);

    this.rootEl
      .querySelector<HTMLButtonElement>("#mobile-viewport-banner-dismiss")
      ?.addEventListener("click", () => this.dismiss());
  }

  getRootElement(): HTMLDivElement {
    return this.rootEl;
  }

  isDismissed(): boolean {
    return this.dismissed;
  }

  dismiss(): void {
    this.dismissed = true;
    this.rootEl.classList.add("is-dismissed");
  }
}
