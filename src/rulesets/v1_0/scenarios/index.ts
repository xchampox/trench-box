import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import { CLAIM_NO_MANS_LAND_SCENARIO } from "./claimNoMansLand";
import { FIELDS_OF_GLORY_SCENARIO } from "./fieldsOfGlory";
import { FROM_BELOW_SCENARIO } from "./fromBelow";
import { GREAT_WAR_SCENARIO } from "./greatWar";
import { HUNT_FOR_HEROES_SCENARIO } from "./huntForHeroes";
import { RELIC_HUNT_SCENARIO } from "./relicHunt";
import { SUPPLY_RAID_SCENARIO } from "./supplyRaid";
import { THE_HIGH_GROUND_SCENARIO } from "./theHighGround";
import type {
  RegisteredScenarioDescriptor,
  RegisteredScenarioId,
} from "./types";

/* ============================================================================
 * Modular Scenario Registry (v1.1: I, II, III, VII, VIII, IX, XI, XII)
 * ========================================================================== */

export const REGISTERED_SCENARIOS_V1_1: readonly RegisteredScenarioDescriptor[] = [
  CLAIM_NO_MANS_LAND_SCENARIO,
  HUNT_FOR_HEROES_SCENARIO,
  RELIC_HUNT_SCENARIO,
  SUPPLY_RAID_SCENARIO,
  FROM_BELOW_SCENARIO,
  FIELDS_OF_GLORY_SCENARIO,
  THE_HIGH_GROUND_SCENARIO,
  GREAT_WAR_SCENARIO,
];

export const SCENARIO_REGISTRY_V1_1: Readonly<
  Record<RegisteredScenarioId, RegisteredScenarioDescriptor>
> = {
  claim_no_mans_land: CLAIM_NO_MANS_LAND_SCENARIO,
  hunt_for_heroes: HUNT_FOR_HEROES_SCENARIO,
  relic_hunt: RELIC_HUNT_SCENARIO,
  supply_raid: SUPPLY_RAID_SCENARIO,
  from_below: FROM_BELOW_SCENARIO,
  fields_of_glory: FIELDS_OF_GLORY_SCENARIO,
  the_high_ground: THE_HIGH_GROUND_SCENARIO,
  great_war: GREAT_WAR_SCENARIO,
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
  return getScenarioById(scenarioId) ?? CLAIM_NO_MANS_LAND_SCENARIO;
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
