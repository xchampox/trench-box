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
  | "relic_hunt"
  | "supply_raid"
  | "from_below"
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

export interface FromBelowGroundDrop {
  id: string;
  x: number;
  y: number;
  z: number;
  count: number;
}

export interface FromBelowRuntimeData {
  /** Remaining Ichor Samples in each Ichor Pit keyed by TerrainPiece.id (initialized to 6 each). */
  pitSamplesByTerrainId: Record<string, number>;
  /** Carried Ichor Sample count per live unitId (0 omitted). */
  carriedSamplesByUnitId: Record<string, number>;
  /** Subset of carried samples on unitId directly stolen by that model via Steal Samples ACTION (for Vial Thief). */
  stolenCarriedByUnitId: Record<string, number>;
  /** Dropped ground Ichor Sample stacks (radius 0.5"). */
  groundDrops: FromBelowGroundDrop[];
  /** Secured Ichor Samples per side (1 VP each). */
  securedSamples: { south: number; north: number };
  /** Cumulative Ichor Samples secured by each unitId across the game (for For Science >= 3). */
  cumulativeSecuredByUnitId: Record<string, number>;
  /** Active unitId if it started its current Activation INSIDE (>50% base overlap) any Ichor Pit (for Splash Back). */
  activationStartedInsidePitUnitId?: string | null;
  /** Monotonic per-Activation invocation counter for Volatile Reaction per-ACTION keying. */
  volatileInvocationSeq?: number;
  /** Deterministic sequence counter for ground drop marker IDs. */
  nextDropSeq?: number;
}

export interface RelicHuntMarkerRecord {
  id: string;
  number: 1 | 2 | 3 | 4 | 5 | 6;
  label: string;
  x: number;
  y: number;
  z: number;
  radiusInches: number;
  removeAfterTurn: 1 | 2 | null;
  active: boolean;
  claimedBySide: "south" | "north" | null;
  claimedByUnitId: string | null;
}

export interface RelicHuntRuntimeData {
  reliquaries: RelicHuntMarkerRecord[];
  turnClaimVpAwarded: { south: number; north: number };
  claimedReliquaryIdsByUnitId: Record<string, string[]>;
  implacableStreakByUnitId: Record<
    string,
    { streak: number; lastTurn: number }
  >;
}

export interface SupplyCacheRecord {
  id: string;
  number: number;
  label: string;
  x: number;
  y: number;
  z: number;
  radiusInches: number;
  placedBySide: "south" | "north";
  intact: boolean;
  destroyedByUnitId?: string | null;
  destroyedTurn?: number | null;
}

export interface SupplyRaidRuntimeData {
  attackerSide: "south" | "north";
  defenderSide: "south" | "north";
  rolesWereTied: boolean;
  attackerCapRollD3?: number;
  caches: SupplyCacheRecord[];
  destroyedCacheIdsByUnitId: Record<string, string[]>;
}

export interface ScenarioCustomRuntimeData {
  /** Unit IDs deployed via Stage-2 `special_board_wide` Infiltrator rules (disqualifies Scenario II `Linebreaker`). */
  deployedViaSpecialInfiltratorIds?: string[];
  /** Activation-start visible enemy IDs keyed by active unitId (for Scenario IX `No Escape`). */
  activationStartVisibleEnemyIds?: Record<string, string[]>;
  /** Consecutive passed Risky Success Rolls in the current Activation (for Scenario IX `Risk It All`). */
  activationRiskyPasses?: { unitId: string; count: number };
  /** Combat log entry IDs already counted toward `activationRiskyPasses` to prevent multi-step double counting. */
  countedRiskyCombatLogIds?: string[];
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
  /** Scenario VIII (From Below) Ichor Pit / Sample / Deed tracking state. */
  fromBelow?: FromBelowRuntimeData;
  /** Scenario III (Relic Hunt) Reliquary / Claim / Deed tracking state. */
  relicHunt?: RelicHuntRuntimeData;
  /** Scenario VII (Supply Raid) Attacker/Defender / Supply Cache / Deed tracking state. */
  supplyRaid?: SupplyRaidRuntimeData;
}

export interface RegisteredScenarioDescriptor extends ScenarioDescriptor {
  id: RegisteredScenarioId;
  shortTitle: string;
  rulesSummaryLine: string;
  allowedArchetypes: readonly BattlefieldArchetypeId[];
  mapLayout?: ScenarioMapLayout;
  anchorObjectives: boolean;
  moraleEnabled: boolean;
  requiresPostDeploySecret: boolean;
}
