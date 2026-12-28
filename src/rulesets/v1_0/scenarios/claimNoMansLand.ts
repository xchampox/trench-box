import {
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
} from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  oppositeSide,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  GloriousDeedDef,
  InfiltratorDeploymentMode,
  MatchState,
  RulesetConstants,
} from "../../../engine/types";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import {
  appendEnvyPettyNobleIfEligible,
  applyLawOfHellIfTriggered,
  buildSharedDescriptorMethods,
  checkEnvyPettyNoble,
  claimGloriousDeedOnce,
  evaluateStandardObjectives,
  findProfileInState,
  recordSpecialInfiltratorUnit,
} from "./deeds";
import {
  buildSpecialInfiltratorConstraints,
  evaluateInfiltratorDeployment,
} from "./infiltratorDeployment";
import type { RegisteredScenarioDescriptor } from "./types";

/* ============================================================================
 * Scenario I: Claim No Man's Land — Glorious Deeds Definitions (v1.1 pp. 78–79)
 * ========================================================================== */

export const CLAIM_NO_MANS_LAND_BASE_DEEDS: readonly GloriousDeedDef[] = [
  {
    id: "gd_bloodletting",
    name: "Bloodletting",
    vp: 1,
    summary:
      "A friendly model's Attack places the 6th BLOOD MARKER or 6th INFECTION MARKER on an enemy model (without taking it Out of Action).",
  },
  {
    id: "gd_holdyourground",
    name: "Hold Your Ground",
    vp: 1,
    summary: "First Warband to pass a Morale Check during the game.",
  },
  {
    id: "gd_lordofwar",
    name: "Lord of War",
    vp: 1,
    summary:
      "A friendly model takes 2 enemy models Out of Action directly with Melee Attacks in a single Turn (including Free Strikes & Slavemaster Fight Command; excludes Fall OoAs).",
  },
  {
    id: "gd_resistandbite",
    name: "Resist and Bite",
    vp: 1,
    summary:
      "A friendly model that began its Activation Down causes an enemy model to be taken Out of Action during that same Activation.",
  },
  {
    id: "gd_suicidalbravery",
    name: "Suicidal Bravery",
    vp: 1,
    summary:
      'A friendly model makes a successful Charge (reaching its declared Charge target) and finishes that Charge move engaged within 1" of at least 2 enemy models.',
  },
];

export function resolveClaimNoMansLandDeeds(
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  return appendEnvyPettyNobleIfEligible(
    CLAIM_NO_MANS_LAND_BASE_DEEDS,
    state,
    ruleset
  );
}

function buildClaimNoMansLandLifecycleHooks(): ScenarioEngineLifecycleHooks {
  return {
    onUnitDeployed: ({ draft, unitId, deployedViaSpecialInfiltrator }) => {
      recordSpecialInfiltratorUnit(draft, unitId, deployedViaSpecialInfiltrator);
    },

    onUnitMoveCommitted: ({ draft, ruleset, unitId, mode }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
      const sc = draft.scenarioState;
      if (!sc || sc.phase !== "activation") return;

      const act = draft.activeActivation;
      const isChargeMove =
        mode === "charge" ||
        (act?.unitId === unitId && act.movementSlot === "charge");
      if (
        !isChargeMove ||
        act?.chargeSucceeded === false ||
        sc.claimedDeeds.gd_suicidalbravery
      ) {
        return;
      }

      const chargerProf = findProfileInState(draft, unitId);
      const chargerState = draft.units[unitId];
      if (!chargerProf || !chargerState) return;

      const meleeRange = ruleset.movement.meleeRangeInches;
      const oppSide = oppositeSide(chargerProf.side);
      const engagedEnemyIds: string[] = [];

      for (const ep of draft.rosters[oppSide].profiles) {
        const eu = draft.units[ep.id];
        if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
        const gap2D = measureBaseEdgeGap2D(
          {
            center: { x: chargerState.x, y: chargerState.y },
            rot: chargerState.rot,
            base: chargerProf.base,
          },
          { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: ep.base }
        ).gap2D;
        const gap3D = measureBaseEdgeGap3D(gap2D, chargerState.z, eu.z);
        if (gap3D <= meleeRange + 1e-4) {
          engagedEnemyIds.push(ep.id);
        }
      }

      if (engagedEnemyIds.length < 2) return;

      const declaredTargets = act?.unitId === unitId ? act.chargeTargetIds : [];
      if (
        declaredTargets.length > 0 &&
        !engagedEnemyIds.includes(declaredTargets[0])
      ) {
        return;
      }

      const activeDeeds = resolveClaimNoMansLandDeeds(draft, ruleset);
      claimGloriousDeedOnce(
        draft,
        ruleset,
        activeDeeds,
        "gd_suicidalbravery",
        chargerProf.side,
        {
          id: chargerProf.id,
          label: `[${chargerProf.code}] ${chargerProf.name}`,
        }
      );
    },

    onCombatSubAttackCommitted: ({
      draft,
      before,
      ruleset,
      attackerId,
      actionMode,
      isMeleeAttack,
      isTrueAttack,
      unitDeltas,
      combatLogEntry,
    }) => {
      const sc = draft.scenarioState;
      if (!sc) return;

      const attackerProf = findProfileInState(draft, attackerId);
      if (!attackerProf) return;

      const attackerSide = attackerProf.side;
      const oppSide = oppositeSide(attackerSide);
      const unitLabel = `[${attackerProf.code}] ${attackerProf.name}`;
      const activeDeeds = resolveClaimNoMansLandDeeds(draft, ruleset);

      const weaponOrSpellLabel = combatLogEntry?.weaponOrSpellLabel ?? "";
      const isPistolShotInFight = /\[PISTOL/i.test(weaponOrSpellLabel);
      const effectiveIsMeleeAttack =
        typeof combatLogEntry?.isMeleeAttack === "boolean"
          ? combatLogEntry.isMeleeAttack
          : typeof isMeleeAttack === "boolean"
          ? isMeleeAttack
          : (actionMode === "fight" || actionMode === "free_strike") &&
            !isPistolShotInFight;

      const isNonAttackSpell =
        actionMode === "spell" &&
        /raining blood|dispassionate gaze/i.test(weaponOrSpellLabel);
      const effectiveIsAttack =
        typeof isTrueAttack === "boolean"
          ? isTrueAttack
          : actionMode === "shoot" ||
            actionMode === "fight" ||
            actionMode === "free_strike" ||
            (actionMode === "spell" &&
              !isNonAttackSpell &&
              combatLogEntry?.actionOutcome !== "NO_ROLL");

      const attackerBeganActivationDown = Boolean(
        (before.activeActivation?.unitId === attackerId &&
          before.activeActivation.beganActivationDown) ||
          (draft.activeActivation?.unitId === attackerId &&
            draft.activeActivation.beganActivationDown)
      );

      const targetRecords: Array<{
        unitId: string;
        directAttackOoA: boolean;
        bloodPlaced: number;
        bloodSpent: number;
        wasOoA: boolean;
        isNowOoA: boolean;
      }> = (
        combatLogEntry
          ? combatLogEntry.targets.map((t) => ({
              unitId: t.unitId,
              directAttackOoA:
                t.directAttackOoA ??
                (t.outcome === "OUT_OF_ACTION" && !t.fallCausedOoA),
              bloodPlaced: t.bloodPlaced ?? 0,
              bloodSpent: t.bloodSpent ?? 0,
            }))
          : unitDeltas.map((d) => ({
              unitId: d.unitId,
              directAttackOoA:
                d.addFlags.includes("ooa") &&
                !(d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly,
              bloodPlaced: Math.max(0, d.markerDeltas.blood ?? 0),
              bloodSpent: 0,
            }))
      ).map((rec) => {
        const beforeTarget = before.units[rec.unitId];
        const afterTarget = draft.units[rec.unitId];
        return {
          ...rec,
          wasOoA: beforeTarget
            ? isUnitNonBlocking(beforeTarget, ruleset.statusFlags)
            : false,
          isNowOoA: afterTarget
            ? isUnitNonBlocking(afterTarget, ruleset.statusFlags)
            : true,
        };
      });

      for (const tRec of targetRecords) {
        const targetProf = draft.rosters[oppSide].profiles.find(
          (p) => p.id === tRec.unitId
        );
        if (!targetProf) continue;

        const beforeTarget = before.units[targetProf.id];
        const afterTarget = draft.units[targetProf.id];

        // 1. Bloodletting (6th Blood OR 6th Infection on enemy not taken OoA)
        if (effectiveIsAttack && !tRec.isNowOoA && afterTarget) {
          const prevBlood = beforeTarget?.markers.blood ?? 0;
          const nextBlood = afterTarget.markers.blood ?? 0;
          const prevInf = beforeTarget?.markers.infection ?? 0;
          const nextInf = afterTarget.markers.infection ?? 0;
          const placedSixthBlood =
            nextBlood === 6 &&
            (prevBlood < 6 || (tRec.bloodSpent > 0 && tRec.bloodPlaced > 0));
          const placedSixthInf = prevInf < 6 && nextInf === 6;
          if (placedSixthBlood || placedSixthInf) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_bloodletting",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }
        }

        // 2. Lord of War (2 direct Melee Attack OoAs in a single Turn)
        if (effectiveIsMeleeAttack && !tRec.wasOoA && tRec.directAttackOoA) {
          const prevKills = sc.turnMeleeKillsByUnit[attackerId] ?? [];
          if (!prevKills.includes(targetProf.id)) {
            prevKills.push(targetProf.id);
            sc.turnMeleeKillsByUnit[attackerId] = prevKills;
          }
          if (prevKills.length >= 2) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_lordofwar",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }
        }

        // 3. Resist and Bite (Began Activation Down -> causes enemy OoA in same Activation)
        if (attackerBeganActivationDown && !tRec.wasOoA && tRec.isNowOoA) {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_resistandbite",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }
      }

      applyLawOfHellIfTriggered(
        draft,
        ruleset,
        attackerProf,
        effectiveIsAttack,
        targetRecords
      );
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
    },

    onUnitMarkersOrFlagsChanged: ({ draft, before, ruleset }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset);
      if (!draft.scenarioState) return;
      const activeDeeds = resolveClaimNoMansLandDeeds(draft, ruleset);
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
    },
  };
}

export function createClaimNoMansLandScenario(opts?: {
  infiltratorMode?: InfiltratorDeploymentMode;
  noInfiltrateObjectiveRadiusInches?: number;
}): RegisteredScenarioDescriptor {
  const infilMode = opts?.infiltratorMode ?? "normal";
  const objBuf = opts?.noInfiltrateObjectiveRadiusInches ?? 0;

  return {
    id: "claim_no_mans_land",
    name: "I. Claim No Man's Land",
    shortTitle: "Claim No Man's Land",
    rulesSummaryLine:
      '4 Turns • 5 Ruin Objectives (+2 VP/turn) • Normal +6" Infiltrators • 5 Deeds',
    summary:
      '4 Turns • 5 Indestructible Objective Ruins (+2 VP/turn for >50% building overlap) • Normal +6" Infiltrator Band • 5 Glorious Deeds (+1 VP each at Game End).',
    maxTurns: 4,
    defaultArchetype: "no_mans_land",
    allowedArchetypes: ["no_mans_land"],
    mapLayout: "claim_no_mans_land",
    anchorObjectives: true,
    moraleEnabled: true,
    requiresPostDeploySecret: false,
    infiltratorMode: infilMode,
    infiltratorNormalBandInches: 6.0,
    ...(objBuf > 0
      ? {
          specialObjectiveBufferInches: objBuf,
          noInfiltrateObjectiveRadiusInches: objBuf,
        }
      : {}),

    ...buildSharedDescriptorMethods({
      moraleEnabled: true,
      getSpecialInfiltratorConstraints: buildSpecialInfiltratorConstraints,
      evaluateInfiltratorCandidate: (state, ruleset, profile, input) =>
        evaluateInfiltratorDeployment({
          state,
          ruleset,
          profile,
          x: input.x,
          y: input.y,
          z: input.z,
          rot: input.rot,
          infiltratorMode: infilMode,
          infiltratorBandInches: 6.0,
          specialObjectiveBufferInches: objBuf,
          useNormalFallback: input.useNormalFallback,
        }),
    }),

    resolveActiveGloriousDeeds: (state, ruleset) =>
      resolveClaimNoMansLandDeeds(state, ruleset),

    evaluateObjectives: (state, ruleset) =>
      evaluateStandardObjectives(state, ruleset, {
        vpPerControlled: 2,
        useHighestZOverride: false,
      }),

    onMoralePassed: (draft, ruleset, side) => {
      const activeDeeds = resolveClaimNoMansLandDeeds(draft, ruleset);
      claimGloriousDeedOnce(
        draft,
        ruleset,
        activeDeeds,
        "gd_holdyourground",
        side
      );
    },

    buildLifecycleHooks: () => buildClaimNoMansLandLifecycleHooks(),
  };
}

export const CLAIM_NO_MANS_LAND_SCENARIO: RegisteredScenarioDescriptor =
  createClaimNoMansLandScenario();
