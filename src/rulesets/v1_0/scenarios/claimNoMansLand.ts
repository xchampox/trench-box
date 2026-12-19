import {
  computeTerrainPiecesCentroid,
  distance2D,
  extractUnifiedTerrainOutlinePolygons,
  isBaseInAreaTerrain,
  isBaseOnOrInUnifiedTerrain,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
} from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  oppositeSide,
  syncDeedsVp,
  type ClassifiedDeploymentUnit,
  type EvaluatedObjectiveStatus,
  type ScenarioDescriptor,
  type ScenarioMoraleSideInfo,
  type SpecialInfiltratorConstraints,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  GloriousDeedDef,
  InfiltratorDeploymentMode,
  MatchState,
  Point2D,
  RulesetConstants,
  Side,
  StartOfTurnTaskRecord,
  UnitProfile,
} from "../../../engine/types";
import {
  collectUnitTraitTokens,
  detectSideDeadlySin,
  evaluateSideMoraleStatus,
} from "../activationRules";
import {
  isWeaponEligibleForAmmunition,
  resolveAmmunitionConferredKeyword,
} from "../combatRules";
import {
  extractInitialKeywordMarkers,
  resolveCatalogModel,
} from "../index";
import { unitHasRedBrigadeGuardDog } from "../factions/newAntiochPassives";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import { unitIsEligibleForMartyrdomPills } from "../factions/trenchPilgrimsPassives";
import { unitHasBinoculars } from "../passiveModifiers";
import {
  resolveBaseArchetypeModelId,
  resolveCatalogEquipmentByIdOrName,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";

/* ============================================================================
 * Scenario 1: Claim No Man's Land — Glorious Deeds Definitions (v1.1 pp. 78–79)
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
      "A friendly model makes a successful Charge (reaching its declared Charge target) and finishes that Charge move engaged within 1\" of at least 2 enemy models.",
  },
];

export const ENVY_PETTY_NOBLE_DEED: GloriousDeedDef = {
  id: "gd_pettynoble",
  name: "Petty Noble (Envy)",
  vp: 1,
  summary:
    "Black Klismos of Envy (with 2+ Hell Knights): A 6th SIN MARKER is placed next to a friendly Hell Knight.",
};

function findSideEligibleForEnvyPettyNoble(
  state: MatchState,
  ruleset: RulesetConstants
): { south: boolean; north: boolean } {
  const checkSide = (side: Side): boolean => {
    const roster = state.rosters[side];
    const isEnvy =
      roster.faction ===
        "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy" ||
      detectSideDeadlySin(state, ruleset, side) === "envy";
    if (!isEnvy) return false;
    let hellKnights = 0;
    for (const p of roster.profiles) {
      if (resolveBaseArchetypeModelId(ruleset.catalog, p) === "md_hellknight") {
        hellKnights += 1;
      }
    }
    return hellKnights >= 2;
  };

  return {
    south: checkSide("south"),
    north: checkSide("north"),
  };
}

function claimGloriousDeedOnce(
  draft: MatchState,
  ruleset: RulesetConstants,
  deedId: string,
  side: Side,
  unit?: { id: string; label: string }
): boolean {
  const sc = draft.scenarioState;
  if (!sc) return false;
  if (sc.claimedDeeds[deedId]) return false;

  const activeDeeds = resolveClaimNoMansLandDeeds(draft, ruleset);
  const def = activeDeeds.find((d) => d.id === deedId);
  if (!def) return false;
  if (def.factionSpecificSide && def.factionSpecificSide !== side) {
    return false;
  }

  sc.claimedDeeds[deedId] = {
    deedId,
    deedName: def.name,
    side,
    turn: draft.turn,
    ...(unit ? { unitId: unit.id, unitLabel: unit.label } : {}),
  };
  syncDeedsVp(draft, ruleset);
  return true;
}

export function resolveClaimNoMansLandDeeds(
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  const list: GloriousDeedDef[] = CLAIM_NO_MANS_LAND_BASE_DEEDS.map((d) => ({
    ...d,
  }));
  const envy = findSideEligibleForEnvyPettyNoble(state, ruleset);
  if (envy.south || envy.north) {
    list.push({
      ...ENVY_PETTY_NOBLE_DEED,
      factionSpecificSide:
        envy.south && !envy.north
          ? "south"
          : envy.north && !envy.south
          ? "north"
          : null,
    });
  }
  return list;
}

/* ============================================================================
 * Unit Deployment Trait Classifier & Ammunition / Martyrdom Pills Hooks
 * ========================================================================== */

function resolveUnitAutoAmmunitionBindings(
  ruleset: RulesetConstants,
  profile: UnitProfile,
  preferred?: Record<string, string>
): Record<string, string> {
  const { catalog } = ruleset;
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const allEquipIds: string[] = [];
  for (const eqRef of profile.loadout?.equipment ?? []) {
    const res = resolveCatalogEquipmentByIdOrName(
      catalog,
      eqRef.id,
      eqRef.name
    );
    const id = (res?.id ?? eqRef.id).toLowerCase();
    const cnt = Math.max(1, Math.round(eqRef.count ?? 1));
    for (let c = 0; c < cnt; c++) {
      allEquipIds.push(id);
    }
  }
  for (const innId of catModel?.innateEquipment ?? []) {
    if (!allEquipIds.includes(innId.toLowerCase())) {
      allEquipIds.push(innId.toLowerCase());
    }
  }

  const ammoItems = allEquipIds.filter(
    (id) => resolveAmmunitionConferredKeyword(catalog, id) !== null
  );
  if (ammoItems.length === 0) return {};

  const candidateWeapons = Array.from(
    new Set(
      allEquipIds.filter(
        (id) => resolveAmmunitionConferredKeyword(catalog, id) === null
      )
    )
  );

  const bound: Record<string, string> = {};
  const usedWeapons = new Set<string>();

  for (const ammoId of ammoItems) {
    // 1. Honor explicit user preference if valid and unbound
    let chosenWeapon: string | null = null;
    if (preferred) {
      for (const [wKey, aVal] of Object.entries(preferred)) {
        const wClean = wKey.toLowerCase().split("#")[0];
        if (
          aVal.toLowerCase() === ammoId &&
          !usedWeapons.has(wClean) &&
          candidateWeapons.includes(wClean) &&
          isWeaponEligibleForAmmunition(catalog, wClean, ammoId)
        ) {
          chosenWeapon = wClean;
          break;
        }
      }
    }

    // 2. Otherwise bind to first eligible weapon on this model
    if (!chosenWeapon) {
      for (const wId of candidateWeapons) {
        if (usedWeapons.has(wId)) continue;
        if (isWeaponEligibleForAmmunition(catalog, wId, ammoId)) {
          chosenWeapon = wId;
          break;
        }
      }
    }

    if (chosenWeapon) {
      bound[chosenWeapon] = ammoId;
      usedWeapons.add(chosenWeapon);
    }
  }

  return bound;
}

function classifyUnitForDeployment(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  opts?: {
    preferredAmmoBindings?: Record<string, string>;
    useMartyrdomPills?: boolean;
  }
): ClassifiedDeploymentUnit {
  const { catalog } = ruleset;
  const effFid = resolveUnitEffectiveFactionId(state, catalog, profile);
  const tokens = collectUnitTraitTokens(profile, catalog, effFid ?? undefined);
  const effKws = resolveEffectiveUnitKeywords(state, catalog, effFid, profile);
  const baseArchetype = resolveBaseArchetypeModelId(catalog, profile);

  const isInsomniac =
    tokens.ids.has("in_insomniac") || tokens.names.has("insomniac");
  // Rulebook pp. 26, 54, 77: Insomniac loses INFILTRATOR if it has it; Forward Positions / deploy-after traits share Stage 2 ordering
  const isInfiltrator =
    !isInsomniac &&
    (effKws.has("INFILTRATOR") ||
      tokens.ids.has("ab_forwardpositions") ||
      tokens.names.has("forward positions"));
  const isParanoid =
    tokens.ids.has("in_paranoid") || tokens.names.has("paranoid");
  const isShellShocked =
    tokens.ids.has("in_shellshocked") ||
    tokens.names.has("shell shocked") ||
    tokens.names.has("shell-shocked");

  const isCompanionSubUnit =
    baseArchetype === "md_trenchcompanion" ||
    (profile.modelId ?? "").toLowerCase() === "md_trenchcompanion";

  const isNotOfThisEarth =
    tokens.ids.has("sk_notofthisearth") ||
    tokens.ids.has("ab_notofthisearth") ||
    tokens.names.has("not of this earth");

  const moraleWeight = isCompanionSubUnit ? 0 : isNotOfThisEarth ? 2 : 1;

  const seedDugInOnOpen =
    tokens.ids.has("eq_shovel") ||
    tokens.ids.has("eq_maridshovel") ||
    tokens.ids.has("eq_engineerbodyarmourandashovelthathastheinnatekeyword") ||
    tokens.names.has("shovel") ||
    tokens.names.has("marid shovel");

  const seedDownOnDeploy =
    tokens.ids.has("eq_cruelhelmet") || tokens.names.has("cruel helmet");

  const hasMartyrdomPillsItem =
    tokens.ids.has("eq_martyrdompills") || tokens.names.has("martyrdom pills");
  const activatesMartyrdomPills =
    hasMartyrdomPillsItem &&
    (opts?.useMartyrdomPills ?? true) &&
    unitIsEligibleForMartyrdomPills(profile, ruleset.catalog);

  const boundAmmunitionMap = resolveUnitAutoAmmunitionBindings(
    ruleset,
    profile,
    opts?.preferredAmmoBindings
  );

  const spawnsDeployableTerrain: ClassifiedDeploymentUnit["spawnsDeployableTerrain"] =
    [];
  if (tokens.ids.has("eq_fieldshrine") || tokens.names.has("field shrine")) {
    spawnsDeployableTerrain.push({
      kind: "field_shrine",
      label: "Field Shrine",
      diameterMm: 40,
      blockingZ: 1.0,
      tags: ["impassable", "blocking", "cover", "field_shrine"],
    });
  }
  if (
    tokens.ids.has("eq_altaroftorment") ||
    tokens.names.has("altar of torment")
  ) {
    spawnsDeployableTerrain.push({
      kind: "altar_of_torment",
      label: "Altar of Torment",
      diameterMm: 60,
      blockingZ: 1.5,
      tags: ["impassable", "blocking", "cover", "altar_of_torment"],
    });
  }

  // Guard against double-seeding BLESSED (X) when profile.keywords already carries resolved equipment keywords:
  // `effKws` already merges model + profile + equipment keywords (deduplicated per exact label).
  const initialMarkers = extractInitialKeywordMarkers([...effKws], ruleset);

  return {
    isInfiltrator,
    isInsomniac,
    isParanoid,
    isShellShocked,
    isCompanionSubUnit,
    countsTowardDeploymentForceCount: true,
    moraleWeight,
    seedDugInOnOpen,
    seedDownOnDeploy,
    activatesMartyrdomPills,
    boundAmmunitionMap,
    spawnsDeployableTerrain,
    initialMarkers,
  };
}

function checkPointIsOpenTerrainForDugIn(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  center: Point2D,
  rot: number,
  z: number
): boolean {
  const minOverlap = ruleset.movement.areaTerrainMinOverlapRatio ?? 0.5;
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const difficultTag = ruleset.movement.difficultTag || "difficult";
  const dangerousTag = ruleset.movement.dangerousTag || "dangerous";
  const freeStep = ruleset.movement.freeStepUpMaxInches;
  const footprint = { center, rot, base: profile.base };

  const inNonOpenTerrain = state.terrain.some(
    (piece) =>
      !piece.tags.includes(impassableTag) &&
      Math.abs(piece.floorZ - z) <= freeStep + 1e-4 &&
      (piece.tags.includes(difficultTag) || piece.tags.includes(dangerousTag)) &&
      isBaseInAreaTerrain(footprint, piece.points, minOverlap)
  );
  return !inNonOpenTerrain;
}

/* ============================================================================
 * Objective Control & Lifecycle Hooks (Glorious Deeds, Law of Hell, Wipe)
 * ========================================================================== */

function evaluateClaimNoMansLandObjectives(
  state: MatchState,
  ruleset: RulesetConstants
): EvaluatedObjectiveStatus[] {
  // Collect unique Objective IDs from terrain pieces or scenarioMarkers
  const objIds: string[] = [];
  for (const m of state.scenarioMarkers) {
    if (m.kind === "objective" && !objIds.includes(m.id)) {
      objIds.push(m.id);
    }
  }
  for (const t of state.terrain) {
    if (t.objectiveId && !objIds.includes(t.objectiveId)) {
      objIds.push(t.objectiveId);
    }
  }

  const out: EvaluatedObjectiveStatus[] = [];

  for (const objId of objIds) {
    const marker = state.scenarioMarkers.find((m) => m.id === objId);
    let pieces = state.terrain.filter((t) => t.objectiveId === objId);
    if (pieces.length === 0 && marker) {
      // Fallback if user manually spawned a marker onto a ruin without objectiveId
      const covering = state.terrain.find((t) =>
        t.points.length >= 3 &&
        distance2D({ x: marker.x, y: marker.y }, computeTerrainPiecesCentroid([t])) < 4.5
      );
      if (covering) {
        pieces = covering.compoundId
          ? state.terrain.filter((t) => t.compoundId === covering.compoundId)
          : [covering];
      }
    }

    const groupKey =
      pieces[0]?.objectiveId ?? pieces[0]?.compoundId ?? pieces[0]?.id ?? objId;
    const center: Point2D =
      pieces.length > 0
        ? computeTerrainPiecesCentroid(pieces)
        : marker
        ? { x: marker.x, y: marker.y }
        : { x: state.board.width * 0.5, y: state.board.height * 0.5 };

    let radiusInches = 3.2;
    let maxVertexDist = 3.2;
    if (pieces.length > 0) {
      let maxD = 2.5;
      for (const p of pieces) {
        for (const pt of p.points) {
          const d = distance2D(center, pt);
          if (d > maxD) maxD = d;
        }
      }
      maxVertexDist = maxD;
      radiusInches = Number((maxD * 0.85).toFixed(2));
    }

    const southUnitIds: string[] = [];
    const northUnitIds: string[] = [];

    if (pieces.length > 0) {
      const cullRadius = maxVertexDist + 2.0;
      for (const side of ["south", "north"] as const) {
        for (const prof of state.rosters[side].profiles) {
          const u = state.units[prof.id];
          // Down models count toward Objective control; OoA models do NOT!
          if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
          if (distance2D({ x: u.x, y: u.y }, center) > cullRadius) continue;
          const onBuilding = isBaseOnOrInUnifiedTerrain(
            { center: { x: u.x, y: u.y }, rot: u.rot, base: prof.base },
            u.z,
            groupKey,
            state.terrain,
            0.5
          );
          if (onBuilding) {
            if (side === "south") southUnitIds.push(prof.id);
            else northUnitIds.push(prof.id);
          }
        }
      }
    }

    let controlledBy: EvaluatedObjectiveStatus["controlledBy"] = "neutral";
    if (southUnitIds.length > northUnitIds.length) {
      controlledBy = "south";
    } else if (northUnitIds.length > southUnitIds.length) {
      controlledBy = "north";
    } else if (southUnitIds.length > 0) {
      controlledBy = "contested";
    }

    const footprintPolygons =
      pieces.length > 0
        ? extractUnifiedTerrainOutlinePolygons(groupKey, state.terrain)
        : [];

    out.push({
      objectiveId: objId,
      label: marker?.label ?? pieces[0]?.compoundLabel ?? objId.toUpperCase(),
      center,
      radiusInches,
      footprintPolygons,
      southUnitIds,
      northUnitIds,
      controlledBy,
      vpValue: 2,
    });
  }

  return out;
}

function buildClaimNoMansLandLifecycleHooks(): ScenarioEngineLifecycleHooks {
  const checkEnvyPettyNoble = (
    draft: MatchState,
    before: MatchState,
    ruleset: RulesetConstants
  ): void => {
    if (!draft.scenarioState || draft.scenarioState.claimedDeeds.gd_pettynoble) {
      return;
    }
    const envySides = findSideEligibleForEnvyPettyNoble(draft, ruleset);
    if (!envySides.south && !envySides.north) return;

    for (const side of ["south", "north"] as const) {
      if (!envySides[side]) continue;
      for (const p of draft.rosters[side].profiles) {
        if (
          resolveBaseArchetypeModelId(ruleset.catalog, p) !== "md_hellknight"
        ) {
          continue;
        }
        const curSin = draft.units[p.id]?.markers.sin ?? 0;
        const prevSin = before.units[p.id]?.markers.sin ?? 0;
        if (prevSin < 6 && curSin === 6) {
          claimGloriousDeedOnce(draft, ruleset, "gd_pettynoble", side, {
            id: p.id,
            label: `[${p.code}] ${p.name}`,
          });
          return;
        }
      }
    }
  };

  return {
    onUnitMoveCommitted: ({ draft, ruleset, unitId, mode }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
      const sc = draft.scenarioState;
      if (!sc || sc.phase !== "activation") return;

      // Glorious Deed #5: Suicidal Bravery (Rulebook pp. 18, 79)
      // Must be a Charge move that successfully reaches its primary declared Charge target (<= 1.0" 3D)
      // AND finishes engaged within <= 1.0" 3D of >= 2 non-OoA enemy models total!
      const act = draft.activeActivation;
      const isChargeMove =
        mode === "charge" ||
        (act?.unitId === unitId && act.movementSlot === "charge");
      if (!isChargeMove || sc.claimedDeeds.gd_suicidalbravery) return;

      const chargerProf =
        draft.rosters.south.profiles.find((p) => p.id === unitId) ??
        draft.rosters.north.profiles.find((p) => p.id === unitId);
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

      // Verify primary declared Charge target was successfully contacted (Rulebook p. 18)
      const declaredTargets =
        act?.unitId === unitId ? act.chargeTargetIds : [];
      if (
        declaredTargets.length > 0 &&
        !engagedEnemyIds.includes(declaredTargets[0])
      ) {
        return;
      }

      claimGloriousDeedOnce(
        draft,
        ruleset,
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

      const attackerProf =
        draft.rosters.south.profiles.find((p) => p.id === attackerId) ??
        draft.rosters.north.profiles.find((p) => p.id === attackerId);
      if (!attackerProf) return;

      const attackerSide = attackerProf.side;
      const oppSide = oppositeSide(attackerSide);
      const unitLabel = `[${attackerProf.code}] ${attackerProf.name}`;

      const weaponOrSpellLabel = combatLogEntry?.weaponOrSpellLabel ?? "";
      // Determine whether this sub-attack is a true Attack (not non-attack spells like Raining Blood, not Torture)
      const isPistolShotInFight = /\[PISTOL/i.test(weaponOrSpellLabel);
      const effectiveIsMeleeAttack =
        typeof isMeleeAttack === "boolean"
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

      // Check if attacker began its current Activation Down (`before` snapshot preserves `activeActivation` even if attack ended activation!)
      const beforeAct = before.activeActivation;
      const attackerBeganActivationDown = Boolean(
        beforeAct &&
          beforeAct.unitId === attackerId &&
          beforeAct.beganActivationDown
      );

      const attackerBaseId = resolveBaseArchetypeModelId(
        ruleset.catalog,
        attackerProf
      );
      const attackerTokens = collectUnitTraitTokens(
        attackerProf,
        ruleset.catalog,
        draft.rosters[attackerSide].faction
      );
      const attackerHasLawOfHell =
        attackerBaseId === "md_wretched" ||
        attackerBaseId === "md_wretchedheretic" ||
        attackerTokens.ids.has("ab_lawofhell") ||
        attackerTokens.names.has("law of hell");
      let triggerLawOfHellFreedom = false;

      const targetRecords: Array<{
        unitId: string;
        directAttackOoA: boolean;
      }> = combatLogEntry
        ? combatLogEntry.targets.map((t) => ({
            unitId: t.unitId,
            directAttackOoA: t.outcome === "OUT_OF_ACTION",
          }))
        : unitDeltas.map((d) => ({
            unitId: d.unitId,
            directAttackOoA:
              d.addFlags.includes("ooa") &&
              !(d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly,
          }));

      for (const tRec of targetRecords) {
        const targetProf = draft.rosters[oppSide].profiles.find(
          (p) => p.id === tRec.unitId
        );
        if (!targetProf) continue; // Ignore friendly splash for enemy-only deeds

        const beforeTarget = before.units[targetProf.id];
        const afterTarget = draft.units[targetProf.id];
        const wasOoA = beforeTarget
          ? isUnitNonBlocking(beforeTarget, ruleset.statusFlags)
          : false;
        const isNowOoA = afterTarget
          ? isUnitNonBlocking(afterTarget, ruleset.statusFlags)
          : true;

        // 1. Glorious Deed #1: Bloodletting (Attack places 6th Blood or 6th Infection on enemy not taken OoA)
        if (effectiveIsAttack && !isNowOoA && afterTarget) {
          const prevBlood = beforeTarget?.markers.blood ?? 0;
          const nextBlood = afterTarget.markers.blood ?? 0;
          const prevInf = beforeTarget?.markers.infection ?? 0;
          const nextInf = afterTarget.markers.infection ?? 0;
          if (
            (prevBlood < 6 && nextBlood === 6) ||
            (prevInf < 6 && nextInf === 6)
          ) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              "gd_bloodletting",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }
        }

        // 2. Glorious Deed #3: Lord of War (2 direct Melee Attack OoAs in a single Turn; excludes Ledge-Fall OoAs per p. 78!)
        if (effectiveIsMeleeAttack && !wasOoA && tRec.directAttackOoA) {
          const prevKills = sc.turnMeleeKillsByUnit[attackerId] ?? [];
          if (!prevKills.includes(targetProf.id)) {
            prevKills.push(targetProf.id);
            sc.turnMeleeKillsByUnit[attackerId] = prevKills;
          }
          if (prevKills.length >= 2) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              "gd_lordofwar",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }
        }

        // 3. Glorious Deed #4: Resist and Bite (Began Activation Down -> causes any enemy OoA in that Activation, including Fall OoAs!)
        if (attackerBeganActivationDown && !wasOoA && isNowOoA) {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            "gd_resistandbite",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }

        // 4. Law of Hell (Compendium p. 14): Wretched of the Legions taking an enemy ELITE OoA gains freedom!
        if (attackerHasLawOfHell && effectiveIsAttack && !wasOoA && isNowOoA) {
          const tFid = resolveUnitEffectiveFactionId(
            draft,
            ruleset.catalog,
            targetProf
          );
          const tKws = resolveEffectiveUnitKeywords(
            draft,
            ruleset.catalog,
            tFid,
            targetProf
          );
          if (tKws.has("ELITE")) {
            triggerLawOfHellFreedom = true;
          }
        }
      }

      if (triggerLawOfHellFreedom) {
        delete draft.units[attackerId];
        draft.rosters[attackerSide].profiles = draft.rosters[
          attackerSide
        ].profiles.filter((p) => p.id !== attackerId);
        if (draft.activeActivation?.unitId === attackerId) {
          draft.activeActivation = null;
        }
        sc.startingMoraleCount[attackerSide] = Math.max(
          0,
          (sc.startingMoraleCount[attackerSide] ?? 1) - 1
        );
      }

      checkEnvyPettyNoble(draft, before, ruleset);
      checkImmediateTableWipe(draft, ruleset);
    },

    onUnitMarkersOrFlagsChanged: ({ draft, before, ruleset }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset);
      if (!draft.scenarioState) return;
      checkEnvyPettyNoble(draft, before, ruleset);
      checkImmediateTableWipe(draft, ruleset);
    },
  };
}

/* ============================================================================
 * Scenario 1 Descriptor Factory & Registry
 * ========================================================================== */

export function createClaimNoMansLandScenario(opts?: {
  infiltratorMode?: InfiltratorDeploymentMode;
  noInfiltrateObjectiveRadiusInches?: number;
}): ScenarioDescriptor {
  return {
    id: "claim_no_mans_land",
    name: "Scenario 1: Claim No Man's Land",
    summary:
      '4 Turns • 5 Indestructible Objective Ruins (+2 VP/turn for >50% building overlap) • Normal +6" Infiltrator Band • 5 Glorious Deeds (+1 VP each at Game End).',
    maxTurns: 4,
    defaultArchetype: "no_mans_land",
    infiltratorMode: opts?.infiltratorMode ?? "normal",
    infiltratorNormalBandInches: 6.0,
    ...(opts?.noInfiltrateObjectiveRadiusInches
      ? {
          noInfiltrateObjectiveRadiusInches:
            opts.noInfiltrateObjectiveRadiusInches,
        }
      : {}),

    resolveActiveGloriousDeeds: (state, ruleset) =>
      resolveClaimNoMansLandDeeds(state, ruleset),

    classifyDeploymentUnit: (state, ruleset, profile, deployOpts) =>
      classifyUnitForDeployment(state, ruleset, profile, deployOpts),

    findPairedCompanionToCoDeploy: (state, ruleset, handlerProfile) => {
      const side = handlerProfile.side;
      const handlerTokens = collectUnitTraitTokens(
        handlerProfile,
        ruleset.catalog,
        state.rosters[side].faction
      );
      const handlerIsCompanion =
        resolveBaseArchetypeModelId(ruleset.catalog, handlerProfile) ===
        "md_trenchcompanion";
      if (handlerIsCompanion) return null;

      // Co-deploy undeployed Trench Companion when its handler (or last non-companion model) deploys
      const undeployedDogs = state.rosters[side].profiles.filter(
        (p) =>
          !state.units[p.id] &&
          p.id !== handlerProfile.id &&
          resolveBaseArchetypeModelId(ruleset.catalog, p) ===
            "md_trenchcompanion"
      );
      if (undeployedDogs.length === 0) return null;

      if (
        handlerTokens.ids.has("eq_trenchcompanion") ||
        handlerTokens.names.has("trench companion") ||
        (handlerProfile.keywords.includes("FIRETEAM") &&
          undeployedDogs.some((d) => d.keywords.includes("FIRETEAM")))
      ) {
        return (
          undeployedDogs.find((d) => d.keywords.includes("FIRETEAM")) ??
          undeployedDogs[0]
        );
      }

      // If this is the side's Leader or last undeployed non-Infiltrator, co-deploy orphan Trench Companion
      const effFid = resolveUnitEffectiveFactionId(
        state,
        ruleset.catalog,
        handlerProfile
      );
      const effKws = resolveEffectiveUnitKeywords(
        state,
        ruleset.catalog,
        effFid,
        handlerProfile
      );
      const remainingOtherStd = state.rosters[handlerProfile.side].profiles.filter(
        (p) => {
          if (p.id === handlerProfile.id || state.units[p.id]) return false;
          const c = classifyUnitForDeployment(state, ruleset, p);
          return !c.isInfiltrator && !c.isCompanionSubUnit;
        }
      );
      if (effKws.has("LEADER") || remainingOtherStd.length === 0) {
        return undeployedDogs[0];
      }
      return null;
    },

    isPointOnOpenTerrainForDugIn: (state, ruleset, profile, center, rot, z) =>
      checkPointIsOpenTerrainForDugIn(state, ruleset, profile, center, rot, z),

    getSpecialInfiltratorConstraints: (
      state,
      ruleset,
      deployerProfile
    ): SpecialInfiltratorConstraints => {
      const depTokens = collectUnitTraitTokens(
        deployerProfile,
        ruleset.catalog,
        state.rosters[deployerProfile.side].faction
      );
      const hasHallucinogenDisguise =
        depTokens.ids.has("ab_hallucinogendisguise") ||
        depTokens.names.has("hallucinogen disguise");

      const oppSide = oppositeSide(deployerProfile.side);
      const enemyRepelZones: SpecialInfiltratorConstraints["enemyRepelZones"] =
        [];

      for (const ep of state.rosters[oppSide].profiles) {
        const eu = state.units[ep.id];
        if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;

        let minGap = 8.0;
        const hasBinoculars = unitHasBinoculars(ep, ruleset.catalog);
        if (hasBinoculars) {
          minGap = Math.max(minGap, 16.0);
        }
        if (!hasHallucinogenDisguise) {
          const eTokens = collectUnitTraitTokens(
            ep,
            ruleset.catalog,
            state.rosters[oppSide].faction
          );
          const isDog =
            resolveBaseArchetypeModelId(ruleset.catalog, ep) ===
            "md_trenchcompanion";
          if (
            isDog &&
            (eTokens.ids.has("ab_guardian") ||
              eTokens.names.has("guardian") ||
              /guardian/i.test(ep.name))
          ) {
            minGap = Math.max(minGap, 12.0);
          }
        }

        // Red Brigade `Guard Dog` (p. 8): enemy models cannot use INFILTRATOR to deploy within 16" (even without LoS)
        const isRedBrigadeGuardDog = unitHasRedBrigadeGuardDog(
          ep,
          ruleset.catalog
        );
        if (isRedBrigadeGuardDog) {
          minGap = Math.max(minGap, 16.0);
        }

        enemyRepelZones.push({
          unitId: ep.id,
          minGapInches: minGap,
          checkLoS:
            isRedBrigadeGuardDog || hasBinoculars
              ? false
              : !hasHallucinogenDisguise,
        });
      }

      return {
        ignoreEnemyLoS: hasHallucinogenDisguise,
        enemyRepelZones,
      };
    },

    countStandingForInitiative: (state, ruleset, side) => {
      const roster = state.rosters[side];
      let count = 0;
      const excludedUnitIds: string[] = [];

      for (const p of roster.profiles) {
        const u = state.units[p.id];
        if (!u) continue;
        if (isUnitNonBlocking(u, ruleset.statusFlags)) continue;
        if (u.flags.includes("down")) continue;

        const tokens = collectUnitTraitTokens(
          p,
          ruleset.catalog,
          roster.faction
        );
        // Rulebook p. 46: Not of this Earth counts as 0 models for Initiative
        if (
          tokens.ids.has("sk_notofthisearth") ||
          tokens.ids.has("ab_notofthisearth") ||
          tokens.names.has("not of this earth")
        ) {
          excludedUnitIds.push(p.id);
          continue;
        }
        count += 1;
      }

      return { count, excludedUnitIds };
    },

    canSideUseMorpheanMind: (state, ruleset, side) => {
      const roster = state.rosters[side];
      if (
        roster.faction ===
        "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth"
      ) {
        return true;
      }
      return detectSideDeadlySin(state, ruleset, side) === "sloth";
    },

    collectStartOfTurnTasks: (): StartOfTurnTaskRecord[] => [],

    evaluateObjectives: (state, ruleset) =>
      evaluateClaimNoMansLandObjectives(state, ruleset),

    evaluateMorale: (state, ruleset, side): ScenarioMoraleSideInfo => {
      const ev = evaluateSideMoraleStatus(state, ruleset, side);
      return {
        side,
        rosterName: ev.rosterName,
        startingMoraleCount: ev.startingMoraleCount,
        shrineCount: ev.shrineCount,
        shrineStandingBonus: ev.shrineStandingBonus,
        effectiveTotal: ev.effectiveTotal,
        downWeight: ev.downCount,
        ooaWeight: ev.ooaCount,
        casualtiesWeight: ev.casualties,
        threshold: ev.threshold,
        thresholdMet: ev.thresholdMet,
        shaken: ev.shaken,
        fled: ev.fled,
        hasProudDefiance: ev.hasProudDefiance,
        hasGreatBanner: ev.hasGreatBanner,
        hasStandingLeader: ev.hasStandingLeader,
        requiresMoraleCheck: ev.requiresMoraleCheck,
        diceMod: ev.suggestedDiceMod,
        modifierBadges: ev.modifierBadges,
      };
    },

    onMoralePassed: (draft, ruleset, side) => {
      claimGloriousDeedOnce(draft, ruleset, "gd_holdyourground", side);
    },

    buildLifecycleHooks: () => buildClaimNoMansLandLifecycleHooks(),
  };
}

export const CLAIM_NO_MANS_LAND_SCENARIO: ScenarioDescriptor =
  createClaimNoMansLandScenario();

export const SCENARIO_REGISTRY_V1_1: Readonly<
  Record<string, ScenarioDescriptor>
> = {
  [CLAIM_NO_MANS_LAND_SCENARIO.id]: CLAIM_NO_MANS_LAND_SCENARIO,
};

export function getScenarioDescriptor(
  scenarioId?: string | null
): ScenarioDescriptor {
  if (scenarioId && SCENARIO_REGISTRY_V1_1[scenarioId]) {
    return SCENARIO_REGISTRY_V1_1[scenarioId];
  }
  return CLAIM_NO_MANS_LAND_SCENARIO;
}
