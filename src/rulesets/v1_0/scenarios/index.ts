import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import { CLAIM_NO_MANS_LAND_SCENARIO } from "./claimNoMansLand";
import { FIELDS_OF_GLORY_SCENARIO } from "./fieldsOfGlory";
import { FROM_BELOW_SCENARIO } from "./fromBelow";
import { GREAT_WAR_SCENARIO } from "./greatWar";
import { HUNT_FOR_HEROES_SCENARIO } from "./huntForHeroes";
import {
  clampInfiltratorDeploymentCursor,
  collectInfiltratorExclusionDiscs,
} from "./infiltratorDeployment";
import { RELIC_HUNT_SCENARIO } from "./relicHunt";
import { SUPPLY_RAID_SCENARIO } from "./supplyRaid";
import { THE_HIGH_GROUND_SCENARIO } from "./theHighGround";
import type {
  RegisteredScenarioDescriptor,
  RegisteredScenarioId,
} from "./types";

function withInteractiveInfiltratorHooks(
  desc: RegisteredScenarioDescriptor
): RegisteredScenarioDescriptor {
  const objBuf =
    desc.specialObjectiveBufferInches ?? desc.noInfiltrateObjectiveRadiusInches;
  return {
    ...desc,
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
    },
    onUnitMarkersOrFlagsChanged: (ctx) => {
      const desc = getScenarioDescriptor(ctx.draft.matchConfig?.scenarioId);
      desc.buildLifecycleHooks().onUnitMarkersOrFlagsChanged?.(ctx);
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
