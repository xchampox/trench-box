import type {
  BattlefieldArchetypeId,
  Point2D,
  TerrainPiece,
} from "../../../engine/types";
import type { ScenarioDescriptor } from "../../../engine/matchLoop";
import type { ScenarioMapLayout } from "../mapGen";

export type RegisteredScenarioId =
  | "claim_no_mans_land"
  | "hunt_for_heroes"
  | "fields_of_glory"
  | "the_high_ground"
  | "great_war";

export type InfiltratorDeploymentTier =
  | "own_dz"
  | "normal_dz_plus_6"
  | "special_board_wide"
  | "illegal";

export interface InfiltratorDeploymentEvaluation {
  ok: boolean;
  z: number;
  rot: number;
  tier: InfiltratorDeploymentTier;
  deployedViaSpecialInfiltrator: boolean;
  reason?: string;
  statusPillText: string;
}

export interface HuntForHeroesSecretSelection {
  assetUnitId: string | null;
  markUnitIds: string[];
}

export interface HighGroundSecretSelection {
  priorityObjectiveId: string;
}

export interface ObjectiveTerrainGroup {
  objectiveId: string;
  label: string;
  center: Point2D;
  radiusInches: number;
  maxVertexDist: number;
  maxTopZ: number;
  pieces: TerrainPiece[];
  footprintPolygons: Point2D[][];
}

export interface ScenarioCustomRuntimeData {
  /** Unit IDs deployed via Stage-2 `special_board_wide` Infiltrator rules (disqualifies Scenario II `Linebreaker`). */
  deployedViaSpecialInfiltratorIds?: string[];
  /** Activation-start visible enemy IDs keyed by active unitId (for Scenario IX `No Escape`). */
  activationStartVisibleEnemyIds?: Record<string, string[]>;
  /** Consecutive passed Risky Success Rolls in the current Activation (for Scenario IX `Risk It All`). */
  activationRiskyPasses?: { unitId: string; count: number };
  /** All enemy unit IDs taken OoA by each unit across the game (for Scenario IX `Reaper`). */
  gameKillsByUnit?: Record<string, string[]>;
  /** All enemy ELITE unit IDs taken OoA by each unit across the game (for Scenario IX `Elite Hunter`). */
  gameEliteKillsByUnit?: Record<string, string[]>;
  /** Unit IDs that have taken at least one opposing model OoA earlier in the game (for Scenario IX `Personal Revenge`). */
  unitIdsThatKilledOpponent?: string[];
  /** Visited Objective IDs per unit across the game (for Scenario XI `King of the Hill`). */
  visitedObjectivesByUnit?: Record<string, string[]>;
  /** Running Diving Charge kill VP tally (Scenario XI). */
  divingChargeVp?: { south: number; north: number };
  /** Great War kill-bounty VP ledger (Scenario XII) & already-scored OoA unit IDs. */
  killCostVp?: { south: number; north: number };
  awardedKillCostUnitIds?: string[];
  /** End-of-Game bonus VP tally (Scenario II Marks/Assets, Scenario XI Top Priority Objectives). */
  endOfGameBonusVp?: { south: number; north: number };
  /** Human-readable End-of-Game breakdown notes. */
  endOfGameSummaryLines?: string[];
}

export interface RegisteredScenarioDescriptor extends ScenarioDescriptor {
  id: RegisteredScenarioId;
  shortTitle: string;
  rulesSummaryLine: string;
  allowedArchetypes: readonly BattlefieldArchetypeId[];
  mapLayout: ScenarioMapLayout;
  anchorObjectives: boolean;
  moraleEnabled: boolean;
  requiresPostDeploySecret: boolean;
}
