import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  MatchState,
  ScenarioCanvasUnitHighlight,
  Side,
} from "../../../engine/types";
import {
  initPieceOfSilverPoolsForState,
  syncPieceOfSilverPoolOnUnitOoA,
} from "../interruptRules";
import { CLAIM_NO_MANS_LAND_SCENARIO } from "./claimNoMansLand";
import { isSecretKeyRevealed } from "./deeds";
import { FIELDS_OF_GLORY_SCENARIO } from "./fieldsOfGlory";
import { FROM_BELOW_SCENARIO } from "./fromBelow";
import { GREAT_WAR_SCENARIO } from "./greatWar";
import {
  getHuntForHeroesSecretForSide,
  HUNT_FOR_HEROES_SCENARIO,
} from "./huntForHeroes";
import {
  clampInfiltratorDeploymentCursor,
  collectInfiltratorExclusionDiscs,
} from "./infiltratorDeployment";
import { RELIC_HUNT_SCENARIO } from "./relicHunt";
import { SUPPLY_RAID_SCENARIO } from "./supplyRaid";
import {
  getHighGroundSecretForSide,
  THE_HIGH_GROUND_SCENARIO,
} from "./theHighGround";
import type {
  RegisteredScenarioDescriptor,
  RegisteredScenarioId,
} from "./types";

/* ============================================================================
 * Viewer-Scoped Asymmetric Secret Intel Canvas Highlight Resolver
 * ----------------------------------------------------------------------------
 * Lives strictly in `src/rulesets/v1_0/scenarios/` (`0` scenario IDs in `src/engine/`)
 * and emits rules-agnostic `ScenarioCanvasUnitHighlight[]` + objective badges.
 * Parameterized by `viewerSide: Side | "shared_hotseat" | "all"` so future
 * Online PvP simply passes `localPlayerSide`.
 * ========================================================================== */

export type SecretIntelViewerScope = Side | "shared_hotseat" | "all";

export interface StagedSecretIntelPreview {
  side: Side;
  assetUnitId?: string | null;
  markUnitIds?: readonly string[];
  priorityObjectiveId?: string | null;
}

export interface VisibleSecretIntelHighlights {
  viewerScope: SecretIntelViewerScope;
  unitHighlights: ScenarioCanvasUnitHighlight[];
  objectiveHighlights: Record<
    string,
    { badgeNote: string; highlighted: boolean }
  >;
}

export function resolveDefaultSecretIntelViewerScope(
  state: MatchState,
  opts?: { refereeOverride?: boolean }
): SecretIntelViewerScope {
  if (opts?.refereeOverride || state.scenarioState?.phase === "game_over") {
    return "all";
  }
  const cfg = state.matchConfig;
  if (!cfg || cfg.provingGround) {
    return "shared_hotseat";
  }
  const southCtrl = cfg.controllers?.south ?? "human";
  const northCtrl = cfg.controllers?.north ?? "human";
  if (southCtrl === "human" && northCtrl === "ai") return "south";
  if (northCtrl === "human" && southCtrl === "ai") return "north";
  return "shared_hotseat";
}

export function resolveVisibleSecretIntelForViewer(
  state: MatchState,
  opts?: {
    viewerSide?: SecretIntelViewerScope;
    refereeOverride?: boolean;
    stagedPreview?: StagedSecretIntelPreview | null;
  }
): VisibleSecretIntelHighlights {
  const viewerScope: SecretIntelViewerScope =
    opts?.viewerSide ??
    resolveDefaultSecretIntelViewerScope(state, {
      refereeOverride: opts?.refereeOverride,
    });

  const cfg = state.matchConfig;
  const sc = state.scenarioState;
  const unitHighlights: ScenarioCanvasUnitHighlight[] = [];
  const objectiveHighlights: Record<
    string,
    { badgeNote: string; highlighted: boolean }
  > = {};

  if (!cfg || !sc?.postDeploySecret) {
    return { viewerScope, unitHighlights, objectiveHighlights };
  }

  const pds = sc.postDeploySecret;
  const isGameOver = sc.phase === "game_over";
  const isChoosingPhase = sc.phase === "post_deploy_secret";
  const staged = isChoosingPhase ? opts?.stagedPreview ?? null : null;

  const canViewSecret = (side: Side, keySuffix: "asset" | "marks" | "priority"): boolean => {
    if (viewerScope === "all" || isGameOver) return true;
    if (viewerScope === side) return true;
    return isSecretKeyRevealed(state, `${side}:${keySuffix}`);
  };

  const sideTag = (s: Side): string => (s === "south" ? "S" : "N");

  if (cfg.scenarioId === "hunt_for_heroes") {
    const assetOwnersByUnit = new Map<string, Side[]>();
    const markOwnersByUnit = new Map<string, Side[]>();

    for (const side of ["south", "north"] as const) {
      const isActivelyStaging = Boolean(
        staged && staged.side === side && !pds.completedSides[side]
      );
      if (isActivelyStaging && staged) {
        if (staged.assetUnitId) {
          const list = assetOwnersByUnit.get(staged.assetUnitId) ?? [];
          if (!list.includes(side)) list.push(side);
          assetOwnersByUnit.set(staged.assetUnitId, list);
        }
        for (const mid of staged.markUnitIds ?? []) {
          const list = markOwnersByUnit.get(mid) ?? [];
          if (!list.includes(side)) list.push(side);
          markOwnersByUnit.set(mid, list);
        }
        continue;
      }

      if (!pds.completedSides[side]) continue;
      const locked = getHuntForHeroesSecretForSide(state, side);
      if (!locked) continue;

      if (locked.assetUnitId && canViewSecret(side, "asset")) {
        const list = assetOwnersByUnit.get(locked.assetUnitId) ?? [];
        if (!list.includes(side)) list.push(side);
        assetOwnersByUnit.set(locked.assetUnitId, list);
      }
      if (canViewSecret(side, "marks")) {
        for (const mid of locked.markUnitIds) {
          const list = markOwnersByUnit.get(mid) ?? [];
          if (!list.includes(side)) list.push(side);
          markOwnersByUnit.set(mid, list);
        }
      }
    }

    const useSidePrefix =
      viewerScope === "all" ||
      isGameOver ||
      (isSecretKeyRevealed(state, "south:marks") &&
        isSecretKeyRevealed(state, "north:marks"));

    const allUnitIds = new Set<string>([
      ...assetOwnersByUnit.keys(),
      ...markOwnersByUnit.keys(),
    ]);

    for (const uid of allUnitIds) {
      const assets = assetOwnersByUnit.get(uid) ?? [];
      const marks = markOwnersByUnit.get(uid) ?? [];
      if (assets.length > 0 && marks.length > 0) {
        const aPart =
          useSidePrefix || assets.length > 1
            ? assets.map((s) => `${sideTag(s)}:🛡`).join("/")
            : "🛡 ASSET";
        const mPart =
          useSidePrefix || marks.length > 1
            ? marks.map((s) => `${sideTag(s)}:🎯`).join("/")
            : "🎯 MARK";
        unitHighlights.push({
          unitId: uid,
          tone: "crimson",
          badgeText: `${aPart} • ${mPart}`,
          ringStyle: "crosshair",
        });
      } else if (assets.length > 0) {
        const badgeText =
          useSidePrefix && viewerScope === "all"
            ? assets.map((s) => `${sideTag(s)}:🛡 ASSET`).join(" / ")
            : "🛡 ASSET";
        unitHighlights.push({
          unitId: uid,
          tone: "emerald_gold",
          badgeText,
          ringStyle: "solid",
        });
      } else if (marks.length > 0) {
        const badgeText =
          marks.length > 1
            ? marks.map((s) => `${sideTag(s)}:🎯`).join(" / ")
            : useSidePrefix && viewerScope === "all"
            ? `${sideTag(marks[0])}:🎯 MARK`
            : "🎯 MARK";
        unitHighlights.push({
          unitId: uid,
          tone: "crimson",
          badgeText,
          ringStyle: "crosshair",
        });
      }
    }
  } else if (cfg.scenarioId === "the_high_ground") {
    const priorityOwnersByObj = new Map<string, Side[]>();
    for (const side of ["south", "north"] as const) {
      const isActivelyStaging = Boolean(
        staged && staged.side === side && !pds.completedSides[side]
      );
      if (isActivelyStaging && staged?.priorityObjectiveId) {
        const list = priorityOwnersByObj.get(staged.priorityObjectiveId) ?? [];
        if (!list.includes(side)) list.push(side);
        priorityOwnersByObj.set(staged.priorityObjectiveId, list);
        continue;
      }
      if (!pds.completedSides[side]) continue;
      if (!canViewSecret(side, "priority")) continue;
      const locked = getHighGroundSecretForSide(state, side);
      if (locked?.priorityObjectiveId) {
        const list = priorityOwnersByObj.get(locked.priorityObjectiveId) ?? [];
        if (!list.includes(side)) list.push(side);
        priorityOwnersByObj.set(locked.priorityObjectiveId, list);
      }
    }

    for (const [objId, sides] of priorityOwnersByObj.entries()) {
      const badgeNote =
        sides.length > 1
          ? sides.map((s) => `${sideTag(s)}:★`).join(" / ")
          : viewerScope === "all" || isGameOver
          ? `${sideTag(sides[0])}:★ PRIORITY`
          : "★ PRIORITY";
      objectiveHighlights[objId] = {
        badgeNote,
        highlighted: true,
      };
    }
  }

  return { viewerScope, unitHighlights, objectiveHighlights };
}

function withInteractiveInfiltratorHooks(
  desc: RegisteredScenarioDescriptor
): RegisteredScenarioDescriptor {
  const objBuf =
    desc.specialObjectiveBufferInches ?? desc.noInfiltrateObjectiveRadiusInches;
  return {
    ...desc,
    onMatchInitialized: (draft, ruleset) => {
      desc.onMatchInitialized?.(draft, ruleset);
      initPieceOfSilverPoolsForState(draft, ruleset);
    },
    collectInfiltratorExclusionDiscs:
      desc.collectInfiltratorExclusionDiscs ??
      ((state, ruleset, profile, opts) =>
        collectInfiltratorExclusionDiscs(state, ruleset, profile, {
          infiltratorMode: opts?.infiltratorMode ?? desc.infiltratorMode,
          useNormalFallback: opts?.useNormalFallback,
          specialObjectiveBufferInches: objBuf,
          specialExcludedTerrainTag: desc.specialTerrainExclusionTag,
          specialExcludedTerrainBufferInches:
            desc.specialTerrainExclusionBufferInches,
        })),
    clampInfiltratorInteractivePose:
      desc.clampInfiltratorInteractivePose ??
      ((state, ruleset, profile, cursorWorld, opts) =>
        clampInfiltratorDeploymentCursor({
          state,
          ruleset,
          profile,
          cursorWorld,
          rot: opts?.rot,
          infiltratorMode: opts?.infiltratorMode ?? desc.infiltratorMode,
          infiltratorBandInches:
            opts?.infiltratorBandInches ?? desc.infiltratorNormalBandInches,
          specialObjectiveBufferInches: objBuf,
          specialExcludedTerrainTag: desc.specialTerrainExclusionTag,
          specialExcludedTerrainBufferInches:
            desc.specialTerrainExclusionBufferInches,
          useNormalFallback: opts?.useNormalFallback,
          refereeOverride: opts?.refereeOverride,
        })),
  };
}

const REGISTERED_CLAIM_NO_MANS_LAND = withInteractiveInfiltratorHooks(
  CLAIM_NO_MANS_LAND_SCENARIO
);
const REGISTERED_HUNT_FOR_HEROES = withInteractiveInfiltratorHooks(
  HUNT_FOR_HEROES_SCENARIO
);
const REGISTERED_RELIC_HUNT = withInteractiveInfiltratorHooks(
  RELIC_HUNT_SCENARIO
);
const REGISTERED_SUPPLY_RAID = withInteractiveInfiltratorHooks(
  SUPPLY_RAID_SCENARIO
);
const REGISTERED_FROM_BELOW = withInteractiveInfiltratorHooks(
  FROM_BELOW_SCENARIO
);
const REGISTERED_FIELDS_OF_GLORY = withInteractiveInfiltratorHooks(
  FIELDS_OF_GLORY_SCENARIO
);
const REGISTERED_THE_HIGH_GROUND = withInteractiveInfiltratorHooks(
  THE_HIGH_GROUND_SCENARIO
);
const REGISTERED_GREAT_WAR = withInteractiveInfiltratorHooks(GREAT_WAR_SCENARIO);

/* ============================================================================
 * Modular Scenario Registry (v1.1: I, II, III, VII, VIII, IX, XI, XII)
 * ========================================================================== */

export const REGISTERED_SCENARIOS_V1_1: readonly RegisteredScenarioDescriptor[] = [
  REGISTERED_CLAIM_NO_MANS_LAND,
  REGISTERED_HUNT_FOR_HEROES,
  REGISTERED_RELIC_HUNT,
  REGISTERED_SUPPLY_RAID,
  REGISTERED_FROM_BELOW,
  REGISTERED_FIELDS_OF_GLORY,
  REGISTERED_THE_HIGH_GROUND,
  REGISTERED_GREAT_WAR,
];

export const SCENARIO_REGISTRY_V1_1: Readonly<
  Record<RegisteredScenarioId, RegisteredScenarioDescriptor>
> = {
  claim_no_mans_land: REGISTERED_CLAIM_NO_MANS_LAND,
  hunt_for_heroes: REGISTERED_HUNT_FOR_HEROES,
  relic_hunt: REGISTERED_RELIC_HUNT,
  supply_raid: REGISTERED_SUPPLY_RAID,
  from_below: REGISTERED_FROM_BELOW,
  fields_of_glory: REGISTERED_FIELDS_OF_GLORY,
  the_high_ground: REGISTERED_THE_HIGH_GROUND,
  great_war: REGISTERED_GREAT_WAR,
};

export function listRegisteredScenarios(): readonly RegisteredScenarioDescriptor[] {
  return REGISTERED_SCENARIOS_V1_1;
}

export function getScenarioById(
  scenarioId?: string | null
): RegisteredScenarioDescriptor | undefined {
  if (!scenarioId) return undefined;
  return (
    SCENARIO_REGISTRY_V1_1 as Record<
      string,
      RegisteredScenarioDescriptor | undefined
    >
  )[scenarioId];
}

export function getScenarioDescriptor(
  scenarioId?: string | null
): RegisteredScenarioDescriptor {
  return getScenarioById(scenarioId) ?? REGISTERED_CLAIM_NO_MANS_LAND;
}

/**
 * Dynamic lifecycle hooks proxy registered once on `EngineStore` in `main.ts`:
 * routes every engine callback to whichever Scenario is currently active on `draft.matchConfig?.scenarioId`.
 */
export function createRegistryScenarioLifecycleHooks(): ScenarioEngineLifecycleHooks {
  return {
    onUnitDeployed: (ctx) => {
      const desc = getScenarioDescriptor(ctx.draft.matchConfig?.scenarioId);
      desc.buildLifecycleHooks().onUnitDeployed?.(ctx);
    },
    onActivationStarted: (ctx) => {
      const desc = getScenarioDescriptor(ctx.draft.matchConfig?.scenarioId);
      desc.buildLifecycleHooks().onActivationStarted?.(ctx);
    },
    onActivationEnded: (ctx) => {
      const desc = getScenarioDescriptor(ctx.draft.matchConfig?.scenarioId);
      desc.buildLifecycleHooks().onActivationEnded?.(ctx);
    },
    onRiskyRollPassed: (ctx) => {
      const desc = getScenarioDescriptor(ctx.draft.matchConfig?.scenarioId);
      desc.buildLifecycleHooks().onRiskyRollPassed?.(ctx);
    },
    onUnitMoveCommitted: (ctx) => {
      const desc = getScenarioDescriptor(ctx.draft.matchConfig?.scenarioId);
      desc.buildLifecycleHooks().onUnitMoveCommitted?.(ctx);
    },
    onCombatSubAttackCommitted: (ctx) => {
      const desc = getScenarioDescriptor(ctx.draft.matchConfig?.scenarioId);
      desc.buildLifecycleHooks().onCombatSubAttackCommitted?.(ctx);
      syncPieceOfSilverPoolOnUnitOoA(ctx.draft, ctx.ruleset);
    },
    onUnitMarkersOrFlagsChanged: (ctx) => {
      const desc = getScenarioDescriptor(ctx.draft.matchConfig?.scenarioId);
      desc.buildLifecycleHooks().onUnitMarkersOrFlagsChanged?.(ctx);
      syncPieceOfSilverPoolOnUnitOoA(ctx.draft, ctx.ruleset);
    },
  };
}

export * from "./types";
export * from "./deeds";
export * from "./infiltratorDeployment";
export * from "./claimNoMansLand";
export * from "./huntForHeroes";
export * from "./relicHunt";
export * from "./supplyRaid";
export * from "./fromBelow";
export * from "./fieldsOfGlory";
export * from "./theHighGround";
export * from "./greatWar";
