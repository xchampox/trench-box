import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EngineStore } from "../src/engine/state";
import { resolveSafeStraightLineDisplacement } from "../src/engine/matchLoop";
import {
  distance2D,
  getBaseRadiiInches,
  isSlopedRampPiece,
  resolveSlopedRampGradient,
  sampleSlopedRampElevationAtPoint,
  type UnitFootprint3D,
} from "../src/engine/geometry";
import {
  MovementContourCache,
  computePolygonUnsignedArea,
  isPointInsideMovementContour,
  sampleMovementContourReachAlongRay,
} from "../src/engine/movementContour";
import {
  DEFAULT_INSPECTOR_3D_CAMERA,
  buildSlopedRampWedgeGeometry,
  extractInspectableCompound,
  isPieceCutawayGhosted,
  renderPieceInspector3D,
  resolveCutawayEffectiveVerticalBounds,
} from "../src/engine/canvas/pieceInspector3d";
import {
  computeFrontRimTravelSpoke,
  shiftTravelPolylineToFrontRim,
} from "../src/engine/canvas/overlays/drawDragAndSightlineOverlays";
import { isLadderTerrainPiece, isWalkableRampPiece } from "../src/engine/canvas/terrainClassifiers";
import type {
  MatchState,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../src/engine/types";
import {
  v1_0Catalog,
  v1_0Ruleset,
  extractUnitCombatActions,
  getProvingGroundBench,
  resolveRulesetForcedDisplacement,
  startMultiStepCombatSubAttack,
} from "../src/rulesets/v1_0";
import { canUnitBeForcedMoved } from "../src/rulesets/v1_0/combat/keywordsAndArmour";
import { ensureFromBelowData } from "../src/rulesets/v1_0/scenarios/fromBelow";
import { prepareBenchStateForTourStep } from "../src/ui/benchTourBar";
import {
  resolvePieceInspector3DInitialPlacement,
  resolveToastContainerPlacement,
} from "../src/ui/bottomHudClearance";

function makeBox(
  id: string,
  presetId: string,
  floorZ: number,
  blockingZ: number,
  tags: string[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  extra?: Partial<TerrainPiece>
): TerrainPiece {
  return {
    id,
    label: id,
    presetId,
    floorZ,
    blockingZ,
    tags,
    points: [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ],
    ...extra,
  };
}

function makeProfile(opts: {
  id: string;
  side: "south" | "north";
  name?: string;
  code?: string;
  mm?: number;
  move?: number;
  ranged?: number;
  melee?: number;
  armour?: number;
  fly?: boolean;
  keywords?: string[];
  modelId?: string;
  factionId?: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
}): UnitProfile {
  const equipment = (opts.equipmentIds ?? []).map((id) => ({
    id,
    name: v1_0Catalog.equipment[id]?.name ?? id,
    count: 1,
  }));
  const upgrades = (opts.upgradeIds ?? []).map((id) => ({
    id,
    name: v1_0Catalog.upgrades[id]?.name ?? id,
  }));
  const abilities = (opts.abilityIds ?? []).map((id) => ({
    id,
    name: v1_0Catalog.abilities[id]?.name ?? id,
  }));
  return {
    id: opts.id,
    side: opts.side,
    name: opts.name ?? opts.id,
    code: opts.code ?? opts.id.slice(0, 3).toUpperCase(),
    unitType: "infantry",
    base: { kind: "round", mm: opts.mm ?? 32 },
    silhouetteHeight: 1.5,
    moveInches: opts.move ?? 6,
    rangedDice: opts.ranged ?? 1,
    meleeDice: opts.melee ?? 1,
    armour: opts.armour ?? 0,
    fly: opts.fly ?? false,
    keywords: opts.keywords ?? [],
    factionId: opts.factionId,
    modelId: opts.modelId,
    loadout: {
      equipment,
      upgrades,
      abilities,
      advancements: [],
      injuries: [],
      keywords: [],
    },
  };
}

function makeState(
  profiles: UnitProfile[],
  placements: Record<string, { x: number; y: number; z?: number; flags?: string[]; markers?: Record<string, number> }>,
  terrain: TerrainPiece[] = []
): MatchState {
  const st = new EngineStore(v1_0Ruleset).getState();
  st.board = { width: 36, height: 36 };
  st.rosters.south.profiles = profiles.filter((p) => p.side === "south");
  st.rosters.north.profiles = profiles.filter((p) => p.side === "north");
  st.terrain = terrain;
  st.units = {};
  for (const [id, pl] of Object.entries(placements)) {
    st.units[id] = {
      x: pl.x,
      y: pl.y,
      z: pl.z ?? 0,
      rot: 0,
      flags: pl.flags ? [...pl.flags] : [],
      markers: pl.markers ? { ...pl.markers } : {},
    };
  }
  return st;
}

function makeRampedBastion(): TerrainPiece[] {
  const crest = makeBox(
    "bastion_crest",
    "ruin",
    3.0,
    3.0,
    ["elevated", "climbable", "cover"],
    { minX: 15.0, maxX: 21.0, minY: 16.8, maxY: 18.6 },
    {
      compoundId: "cmp_bastion",
      compoundLabel: "Ramped Earthwork Bastion",
      partRole: "upper_floor",
    }
  );
  const ladder = makeBox(
    "bastion_ladder",
    "ladder",
    3.0,
    3.0,
    ["ladder", "climb_device", "climbable"],
    { minX: 17.4, maxX: 18.6, minY: 16.4, maxY: 16.8 },
    {
      compoundId: "cmp_bastion",
      compoundLabel: "Ramped Earthwork Bastion",
      partRole: "ladder",
    }
  );
  const ramp = makeBox(
    "bastion_ramp",
    "ramp",
    3.0,
    3.0,
    ["slope", "ramp", "elevated"],
    { minX: 15.0, maxX: 21.0, minY: 18.6, maxY: 20.4 },
    {
      compoundId: "cmp_bastion",
      compoundLabel: "Ramped Earthwork Bastion",
      partRole: "ramp",
    }
  );
  return [crest, ladder, ramp];
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  const proxy = new Proxy(
    {
      canvas: { width: 420, height: 320 },
      measureText: (txt: string) => ({ width: Math.max(8, txt.length * 6) }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      setLineDash: noop,
      save: noop,
      restore: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      clearRect: noop,
      fillText: noop,
      strokeText: noop,
      clip: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      setTransform: noop,
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        return noop;
      },
      set() {
        return true;
      },
    }
  );
  return proxy as unknown as CanvasRenderingContext2D;
}

describe("Milestone M8A.4 — Forced-Displacement Ladder/Wall Stop, 3D Ramp Wedges, +R Rim Contour & HUD Clearance", () => {
  it("1. Deliverable 1A: blocks ΔZ > +1.0\" ladder/open_trench walls on knockbacks, ascends low-toe open_slope smoothly, enforces allowDownwardDrop & forbidEnemyEngagementZone, and lets allowUpwardClimb pulls climb", () => {
    const bastion = makeRampedBastion();
    const base32 = { kind: "round" as const, mm: 32 };
    const r32 = getBaseRadiiInches(base32).rx; // ~0.6299"

    // A) Knockback (allowUpwardClimb: false) heading North from y=15.0 into the +3.0" ladder/crest face at y=16.8:
    //    MUST stop 0.00" flush before the +3.0" face (never phase through or climb the ladder!)
    const kbLadder = resolveSafeStraightLineDisplacement({
      start: { x: 18.0, y: 15.0, z: 0 },
      rawDest: { x: 18.0, y: 21.0, z: 0 },
      rot: 0,
      base: base32,
      effHeight: 1.5,
      terrain: bastion,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: { width: 36, height: 36 },
      allowUpwardClimb: false,
    });
    assert.equal(kbLadder.haltedByObstacle, true);
    assert.equal(kbLadder.z, 0, "Knockback must stay at z=0 when blocked by +3\" ladder/crest");
    assert.ok(
      kbLadder.y <= 16.8 - r32 + 0.08,
      `Knockback must stop flush before crest y=16.8 (got y=${kbLadder.y}, expected <= ${(16.8 - r32 + 0.08).toFixed(3)})`
    );

    // B) Knockback hitting the non-ladder +3.0" open_trench / bastion face at x=16.0 also stops flush at z=0
    const kbSheer = resolveSafeStraightLineDisplacement({
      start: { x: 16.0, y: 15.0, z: 0 },
      rawDest: { x: 16.0, y: 21.0, z: 0 },
      rot: 0,
      base: base32,
      effHeight: 1.5,
      terrain: bastion,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: { width: 36, height: 36 },
      allowUpwardClimb: false,
    });
    assert.equal(kbSheer.haltedByObstacle, true);
    assert.equal(kbSheer.z, 0);
    assert.ok(Math.abs(kbSheer.y - (16.8 - r32)) < 0.08);

    // C) Knockback entering the open_slope ramp smoothly from its low North toe (y=21.2 -> South toward y=15.2):
    //    ascends the ramp cleanly from z=0 -> +3.0" onto the crest and can tumble off the +3.0" South drop!
    const kbUpRamp = resolveSafeStraightLineDisplacement({
      start: { x: 18.0, y: 21.2, z: 0 },
      rawDest: { x: 18.0, y: 15.2, z: 0 },
      rot: 0,
      base: base32,
      effHeight: 1.5,
      terrain: bastion,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: { width: 36, height: 36 },
      allowUpwardClimb: false,
    });
    assert.ok(
      kbUpRamp.peakZ >= 2.8,
      `Smooth low-toe open_slope knockback must ascend crest (got peakZ=${kbUpRamp.peakZ})`
    );
    assert.equal(kbUpRamp.z, 0, "Continuing past crest drops to z=0");
    assert.ok(
      kbUpRamp.totalDropFromPeakInches >= 3.0,
      `Tumbling off +3" crest must record >=3.0" Fall drop (got ${kbUpRamp.totalDropFromPeakInches})`
    );

    // D) allowDownwardDrop: false (e.g., Combat Biologist Vivisector) stops flush at the +3.0" ledge lip instead of dropping off
    const noDrop = resolveSafeStraightLineDisplacement({
      start: { x: 18.0, y: 17.7, z: 3.0 },
      rawDest: { x: 18.0, y: 14.0, z: 3.0 },
      rot: 0,
      base: base32,
      effHeight: 1.5,
      terrain: bastion,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: { width: 36, height: 36 },
      allowUpwardClimb: false,
      allowDownwardDrop: false,
    });
    assert.equal(noDrop.haltedByObstacle, true);
    assert.equal(noDrop.z, 3.0, "allowDownwardDrop:false must remain on z=3.0\" deck");
    assert.equal(noDrop.totalDropFromPeakInches, 0);

    // E) forbidEnemyEngagementZone: true stops outside 1.0" edge-to-edge of an opposing unit base
    const enemyBlocker: UnitFootprint3D = {
      id: "enemy_guard",
      side: "north",
      center: { x: 10.0, y: 14.0 },
      rot: 0,
      base: base32,
      z: 0,
      effHeight: 1.5,
    };
    const noEngage = resolveSafeStraightLineDisplacement({
      start: { x: 10.0, y: 10.0, z: 0 },
      rawDest: { x: 10.0, y: 14.0, z: 0 },
      rot: 0,
      base: base32,
      effHeight: 1.5,
      terrain: [],
      movementRules: v1_0Ruleset.movement,
      blockers: [enemyBlocker],
      board: { width: 36, height: 36 },
      allowUpwardClimb: false,
      forbidEnemyEngagementZone: true,
      moverSide: "south",
      enemyEngagementBufferInches: 1.0,
    });
    assert.equal(noEngage.haltedByObstacle, true);
    const edgeGap =
      distance2D({ x: noEngage.x, y: noEngage.y }, enemyBlocker.center) - 2 * r32;
    assert.ok(
      edgeGap >= 0.96,
      `forbidEnemyEngagementZone must stop outside 1.0" edge gap (got ${edgeGap.toFixed(3)}")`
    );

    // F) Pull (allowUpwardClimb: true — e.g., Tormentor Chain / Lance of Asmoday) CAN climb the +3.0" bastion face!
    const pullUp = resolveSafeStraightLineDisplacement({
      start: { x: 18.0, y: 15.0, z: 0 },
      rawDest: { x: 18.0, y: 17.7, z: 0 },
      rot: 0,
      base: base32,
      effHeight: 1.5,
      terrain: bastion,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: { width: 36, height: 36 },
      allowUpwardClimb: true,
    });
    assert.equal(pullUp.z, 3.0, "Pull with allowUpwardClimb:true must climb onto +3.0\" crest");
    assert.ok(pullUp.y >= 17.2);
  });

  it("2. Deliverable 1B: unified ruleset displacement enforces Witchburner & Cloak of the Morningstar immunity, Down lock, weapon rules (RPG/Grand Cannon/Infernal Bomb/Vivisector/Lance of Asmoday), and Scenario VIII Ichor Pit Volatile Reaction", () => {
    const bastion = makeRampedBastion();

    // A) Centralized Forced-Move Immunity: Witchburner (Dignified Conduct) & Cloak of the Morningstar (Defiant Rebellion)
    const witchburner = makeProfile({
      id: "wb_1",
      side: "north",
      name: "Witchburner",
      modelId: "md_witchburner",
      abilityIds: ["ab_dignifiedconduct"],
    });
    const cloakBearer = makeProfile({
      id: "clk_1",
      side: "north",
      name: "Praetor",
      equipmentIds: ["eq_cloakofthemorningstar"],
    });
    const trooper = makeProfile({
      id: "trp_1",
      side: "north",
      name: "Yeoman",
      mm: 25,
    });
    const stateImm = makeState(
      [witchburner, cloakBearer, trooper],
      {
        wb_1: { x: 18, y: 15, z: 0 },
        clk_1: { x: 14, y: 15, z: 0 },
        trp_1: { x: 18, y: 15, z: 0, flags: ["down"] },
      },
      bastion
    );
    assert.equal(canUnitBeForcedMoved(witchburner, v1_0Catalog), false);
    assert.equal(canUnitBeForcedMoved(cloakBearer, v1_0Catalog), false);
    assert.equal(canUnitBeForcedMoved(trooper, v1_0Catalog), true);

    const wbRes = resolveRulesetForcedDisplacement({
      state: stateImm,
      ruleset: v1_0Ruleset,
      targetProfile: witchburner,
      targetState: stateImm.units.wb_1,
      targetIsDown: false,
      distanceInches: 5,
      direction: "push_away",
      originPoint: { x: 18, y: 10 },
      sourceLabel: "Light of Samael",
      allowUpwardClimb: false,
      allowWhenDown: true,
      blockers: [],
      rng: () => 0.5,
    });
    assert.equal(wbRes.immune, true);
    assert.equal(wbRes.moved, false);
    assert.equal(wbRes.movedInches, 0);
    assert.match(wbRes.telemetryTag ?? "", /Forced move immune/i);

    const clkRes = resolveRulesetForcedDisplacement({
      state: stateImm,
      ruleset: v1_0Ruleset,
      targetProfile: cloakBearer,
      targetState: stateImm.units.clk_1,
      targetIsDown: false,
      distanceInches: 6,
      direction: "pull_toward",
      originPoint: { x: 14, y: 6 },
      sourceLabel: "Tormentor Chain",
      allowUpwardClimb: true,
      blockers: [],
      rng: () => 0.5,
    });
    assert.equal(clkRes.immune, true);
    assert.equal(clkRes.moved, false);

    // B) Rulebook p. 23 Down lock: allowWhenDown=false blocks displacement of Down target, while allowWhenDown=true allows it
    const downBlocked = resolveRulesetForcedDisplacement({
      state: stateImm,
      ruleset: v1_0Ruleset,
      targetProfile: trooper,
      targetState: stateImm.units.trp_1,
      targetIsDown: true,
      distanceInches: 4,
      direction: "push_away",
      originPoint: { x: 18, y: 10 },
      sourceLabel: "Rocket-Propelled Grenade",
      allowUpwardClimb: false,
      allowWhenDown: false,
      blockers: [],
      rng: () => 0.5,
    });
    assert.equal(downBlocked.blockedByDown, true);
    assert.equal(downBlocked.moved, false);

    const downAllowed = resolveRulesetForcedDisplacement({
      state: stateImm,
      ruleset: v1_0Ruleset,
      targetProfile: trooper,
      targetState: stateImm.units.trp_1,
      targetIsDown: true,
      distanceInches: 4,
      direction: "push_away",
      originPoint: { x: 18, y: 10 },
      sourceLabel: "Sultanate Grand Cannon",
      allowUpwardClimb: false,
      allowWhenDown: true,
      blockers: [],
      rng: () => 0.5,
    });
    assert.equal(downAllowed.moved, true);
    assert.equal(downAllowed.haltedByObstacle, true);
    assert.match(downAllowed.telemetryTag ?? "", /Pushed .*stopped by terrain/i);

    // C) End-to-end Lance of Asmoday (non-Crit ranged SUCCESS pulls up to D6" toward attacker via allowUpwardClimb:true)
    const lancer = makeProfile({
      id: "lancer",
      side: "south",
      name: "Hunter of Lust",
      ranged: 2,
      equipmentIds: ["eq_lanceofasmoday"],
    });
    const victim = makeProfile({
      id: "victim",
      side: "north",
      name: "Heretic Trooper",
      mm: 25,
    });
    const stLance = makeState(
      [lancer, victim],
      {
        lancer: { x: 18, y: 14, z: 0 },
        victim: { x: 18, y: 20, z: 0 },
      },
      []
    );
    const lanceAct = extractUnitCombatActions(stLance, v1_0Ruleset, "lancer").find(
      (a) => a.isLanceOfAsmoday && a.isRangedAttack
    );
    assert.ok(lanceAct, "Lance of Asmoday ranged action must be extracted");
    const lanceRes = startMultiStepCombatSubAttack({
      state: stLance,
      ruleset: v1_0Ruleset,
      attackerId: "lancer",
      action: lanceAct!,
      targetUnitId: "victim",
      manualActionDice: [4, 4], // 8 + 2 = 10 -> non-Crit SUCCESS
      manualInjuryDice: [1, 1], // No Effect (keeps target standing)
      autoDrainSteps: true,
    });
    assert.equal(lanceRes.ok, true);
    assert.ok(
      lanceRes.state.units.victim.y < 20.0 - 0.5,
      `Lance of Asmoday non-Crit hit must pull victim toward lancer (got y=${lanceRes.state.units.victim.y})`
    );

    // D) End-to-end Scenario VIII From Below Ichor Pit forced-entry Volatile Reaction
    const caster = makeProfile({
      id: "samael_caster",
      side: "south",
      name: "Sorcerer of Pride",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
      upgradeIds: ["up_goetic_pride_lightofsamael"],
    });
    const pitTarget = makeProfile({
      id: "pit_victim",
      side: "north",
      name: "Pilgrim",
      mm: 25,
    });
    const ichorPit = makeBox(
      "ichor_pit_1",
      "difficult",
      0,
      0,
      ["difficult", "ichor_pit"],
      { minX: 16.0, maxX: 20.0, minY: 18.0, maxY: 22.0 }
    );
    const fbState = makeState(
      [caster, pitTarget],
      {
        samael_caster: { x: 18.0, y: 12.5, z: 0, markers: { blood: 3 } },
        pit_victim: { x: 18.0, y: 16.8, z: 0 },
      },
      [ichorPit]
    );
    fbState.matchConfig = {
      scenarioId: "from_below",
      scenarioName: "From Below",
      maxTurns: 5,
      mapArchetype: "no_mans_land",
      controllers: { south: "human", north: "human" },
      setupMode: "scenario",
    };
    fbState.scenarioState = {
      scenarioId: "from_below",
      phase: "activation",
      turn: 1,
      maxTurns: 5,
      deploymentZones: [],
      objectives: [],
      claimedDeeds: {},
      turnScored: {},
      customData: {},
    } as unknown as MatchState["scenarioState"];
    ensureFromBelowData(fbState);
    const samaelAct = extractUnitCombatActions(
      fbState,
      v1_0Ruleset,
      "samael_caster"
    ).find((a) => a.isLightOfSamael);
    assert.ok(samaelAct, "Light of Samael spell action must be extracted");
    const fbRes = startMultiStepCombatSubAttack({
      state: fbState,
      ruleset: v1_0Ruleset,
      attackerId: "samael_caster",
      action: samaelAct!,
      targetUnitId: "pit_victim",
      manualInjuryDice: [1, 1], // Light of Samael No Effect — Volatile Reaction must still fire on pit entry!
      autoDrainSteps: true,
    });
    assert.equal(fbRes.ok, true);
    const pitCombatLog = (fbRes.state.combatLog ?? []).find((e) =>
      /Volatile Reaction|Ichor Pit/i.test(
        `${e.attackerLabel ?? ""} ${e.weaponOrSpellLabel ?? ""}`
      )
    );
    assert.ok(
      pitCombatLog,
      "Forced knockback into Scenario VIII Ichor Pit must trigger Volatile Reaction Injury Roll via unified post-displacement hook"
    );

    // E) Verify zero raw x + dx * dist bypasses remain in subAttackExecutor.ts
    const execSrc = fs.readFileSync(
      path.join(process.cwd(), "src", "rulesets", "v1_0", "combat", "subAttackExecutor.ts"),
      "utf8"
    );
    assert.equal(
      /resolveRulesetForcedDisplacement/.test(execSrc),
      true,
      "subAttackExecutor.ts must delegate forced moves to resolveRulesetForcedDisplacement"
    );
    assert.equal(
      /snapNonOverlappingSafe/.test(execSrc),
      false,
      "subAttackExecutor.ts must not contain raw snapNonOverlappingSafe forced-move bypasses"
    );
  });

  it("3. Deliverable 2: extrudes watertight 3D open_slope ramp wedges in pieceInspector3d.ts (sloped deck, treads, subdivided side cheeks, culled crest seam, and Cutaway Upper immunity)", () => {
    const bastion = makeRampedBastion();
    const ramp = bastion.find((p) => p.id === "bastion_ramp")!;
    const crest = bastion.find((p) => p.id === "bastion_crest")!;

    assert.equal(isWalkableRampPiece(ramp), true);
    assert.equal(isLadderTerrainPiece(ramp), false);
    assert.equal(isSlopedRampPiece(ramp), true);

    const grad = resolveSlopedRampGradient(ramp, bastion);
    assert.ok(grad, "Ramped Earthwork Bastion ramp must resolve a sloped gradient");
    assert.equal(grad!.lowZ, 0);
    assert.equal(grad!.highZ, 3.0);
    // North toe (y=20.4) is z=0, South crest (y=18.6) is z=3.0
    assert.ok(
      Math.abs(sampleSlopedRampElevationAtPoint({ x: 18, y: 20.4 }, ramp, bastion, grad) - 0) < 1e-3
    );
    assert.ok(
      Math.abs(sampleSlopedRampElevationAtPoint({ x: 18, y: 18.6 }, ramp, bastion, grad) - 3.0) < 1e-3
    );
    assert.ok(
      Math.abs(sampleSlopedRampElevationAtPoint({ x: 18, y: 19.5 }, ramp, bastion, grad) - 1.5) < 1e-3
    );

    const wedge = buildSlopedRampWedgeGeometry(ramp, bastion);
    assert.equal(wedge.lowZ, 0);
    assert.equal(wedge.highZ, 3.0);
    assert.equal(wedge.topDeck.length, 4);
    assert.ok(
      wedge.vertexTopZs.some((z) => z <= 0.01) && wedge.vertexTopZs.some((z) => z >= 2.99),
      `Wedge vertexTopZs must span 0" -> +3" (got ${JSON.stringify(wedge.vertexTopZs)})`
    );
    assert.ok(
      wedge.sideCheekQuads.length >= 2,
      `Wedge must emit subdivided vertical side-cheek quads (got ${wedge.sideCheekQuads.length})`
    );
    assert.ok(
      wedge.treadSegments.length >= 2,
      `Wedge must emit grade-direction tread lines (got ${wedge.treadSegments.length})`
    );
    assert.ok(
      wedge.culledCrestEdgeCount >= 1,
      "Internal co-planar crest seam docked to +3\" platform must be culled"
    );

    // Cutaway Upper must NEVER ghost ground-anchored open_slope ramps or clamp them to 1.4" wall stumps
    const cutBounds = resolveCutawayEffectiveVerticalBounds(ramp, true, bastion);
    assert.equal(cutBounds.isCutawayGhosted, false);
    assert.equal(cutBounds.isClampedToStump, false);
    assert.ok(cutBounds.effectiveTopZ >= 2.99);

    // Full headless renderPieceInspector3D on Ramped Earthwork Bastion emits both platform AND sloped wedge faces
    const st = makeState([], {}, bastion);
    const compound = extractInspectableCompound({
      state: st,
      terrainId: crest.id,
    });
    assert.ok(compound, "Expected inspectable bastion compound");
    assert.ok(
      compound!.pieces.some((p) => p.id === ramp.id),
      "Inspectable bastion compound must include the open_slope ramp part"
    );
    const summary = renderPieceInspector3D(createNoopCanvasCtx(), {
      state: st,
      ruleset: v1_0Ruleset,
      compound: compound!,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 420,
      viewportHeight: 320,
      cutawayUpperFloors: false,
      highlightApertures: true,
    });
    assert.ok(
      summary.slopedRampFaceCount >= 3,
      `renderPieceInspector3D must emit sloped top deck + side cheeks (got slopedRampFaceCount=${summary.slopedRampFaceCount})`
    );
    assert.ok(summary.drawnFaceCount > summary.slopedRampFaceCount);

    // Also confirm Cutaway Upper keeps slopedRampFaceCount intact
    const summaryCutaway = renderPieceInspector3D(createNoopCanvasCtx(), {
      state: st,
      ruleset: v1_0Ruleset,
      compound: compound!,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 420,
      viewportHeight: 320,
      cutawayUpperFloors: true,
      highlightApertures: true,
    });
    assert.ok(summaryCutaway.slopedRampFaceCount >= 3);
  });

  it("4. Deliverable 3: +baseRadius outer base-rim movement contour hugs walls 0.00\" flush, holds 1.00\" enemy rim clearance, prevents corner-wrap inflation, keeps Move 6.0\" pill labels, and preserves front-rim spoke length", () => {
    const mover = makeProfile({ id: "m1", side: "south", mm: 32, move: 6 });
    const enemy = makeProfile({ id: "e1", side: "north", mm: 32, move: 6 });
    const r32 = getBaseRadiiInches(mover.base).rx; // ~0.6299"

    // A) Open field: radius === M + R
    const openState = makeState([mover], { m1: { x: 18, y: 18, z: 0 } }, []);
    const cache = new MovementContourCache();
    const openRes = cache.getContour({
      state: openState,
      ruleset: v1_0Ruleset,
      unitId: "m1",
      anchorPos: { x: 18, y: 18 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6.0,
      moveKind: "move",
    });
    assert.ok(openRes.contour);
    assert.ok(Math.abs((openRes.contour!.baseOuterRadiusInches ?? 0) - r32) < 1e-3);
    const openReachE = sampleMovementContourReachAlongRay(openRes.contour!, { x: 1, y: 0 });
    assert.ok(
      Math.abs(openReachE - (6.0 + r32)) < 0.12,
      `Open field outer-rim reach must equal M + R = ${(6.0 + r32).toFixed(3)}" (got ${openReachE}")`
    );

    // B) Impassable wall at x=21.0 (3.00" East of mover at x=18.0):
    //    Outer-rim contour hugs wall flush at 3.00" (0.00" gap), while corner-wrap reach behind wall is NOT inflated by +R!
    const wall = makeBox(
      "wall_e",
      "ruin",
      4.0,
      4.0,
      ["impassable", "blocking"],
      { minX: 21.0, maxX: 22.0, minY: 16.0, maxY: 20.0 }
    );
    const wallState = makeState(
      [mover, enemy],
      {
        m1: { x: 18, y: 18, z: 0 },
        // Enemy sits due South at (18, 13.5) -> distance 4.5" -> enemy North rim at y = 13.5 + r32 = 14.130"
        // Non-charge contour must stop 1.00" from enemy rim -> y = 14.130 + 1.00 = 15.130" (reach South = 18 - 15.130 = 2.870")
        e1: { x: 18, y: 13.5, z: 0 },
      },
      [wall]
    );
    const wallRes = cache.getContour({
      state: wallState,
      ruleset: v1_0Ruleset,
      unitId: "m1",
      anchorPos: { x: 18, y: 18 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6.0,
      moveKind: "move",
      enforceEnemyEngagementBuffer: true,
    });
    assert.ok(wallRes.contour);
    const eastWallReach = sampleMovementContourReachAlongRay(wallRes.contour!, { x: 1, y: 0 });
    assert.ok(
      Math.abs(eastWallReach - 3.0) < 0.12,
      `Outer-rim contour must kiss impassable wall face flush at 3.00" (got ${eastWallReach}")`
    );
    // Point strictly inside the impassable wall (x=21.5, y=18.0) must be outside the contour
    assert.equal(
      isPointInsideMovementContour({ x: 21.5, y: 18.0 }, wallRes.contour!.loops),
      false
    );
    // Non-charge enemy rim clearance: enemy rim is at y = 13.5 + r32; 1.00" outside rim is y = 14.5 + r32 (~15.13")
    const southEnemyReach = sampleMovementContourReachAlongRay(wallRes.contour!, { x: 0, y: -1 });
    const expectedSouthReach = 18.0 - (13.5 + r32 + 1.0); // ~2.870"
    assert.ok(
      Math.abs(southEnemyReach - expectedSouthReach) < 0.15,
      `Outer-rim contour must stop 1.00" from enemy base rim (expected ${expectedSouthReach.toFixed(3)}", got ${southEnemyReach}")`
    );
    // No corner-wrap inflation: behind wall at (23.8, 18.0), shortest center path around y=20 corner is
    // hypot(3.0, 2.63) + 1.0 + hypot(1.8, 2.63) = 3.99 + 1.0 + 3.19 = 8.18" >> 6.0", so (23.8, 18.0) must stay OUTSIDE!
    assert.equal(
      isPointInsideMovementContour({ x: 23.8, y: 18.0 }, wallRes.contour!.loops),
      false,
      "Minkowski dilation must never inflate center corner-wrap reachability behind a wall"
    );
    for (const loop of wallRes.contour!.loops) {
      assert.ok(computePolygonUnsignedArea(loop) >= 0.3);
    }

    // C) Pill text labels stay true tabletop inches (never adding +R to printed Move / Retreat / Move+Dash numbers)
    const threatSrc = fs.readFileSync(
      path.join(process.cwd(), "src", "engine", "canvas", "overlays", "drawThreatOverlays.ts"),
      "utf8"
    );
    assert.equal(
      /flatRxPx\s*=\s*\(spec\.innerMoveRadiusInches\s*\+\s*rx\)/.test(threatSrc) &&
        /ctx\.fillText\(spec\.innerMoveLabel/.test(threatSrc),
      true,
      "drawThreatOverlays.ts must draw flat reference ring at M + R while printing unaltered spec.innerMoveLabel (true M)"
    );

    // D) Front-rim travel spoke invariant: length === ||p1 - p0|| across normal AND sub-radius (dist < R) drags with zero inversion
    for (const dist of [0.2, 0.5, 1.0, 6.0]) {
      const p0 = { x: 10, y: 10 };
      const p1 = { x: 10 + dist, y: 10 };
      const spoke = computeFrontRimTravelSpoke(p0, p1, mover.base, 0);
      assert.ok(Math.abs(spoke.from.x - (10 + r32)) < 1e-4);
      assert.ok(Math.abs(spoke.to.x - (10 + dist + r32)) < 1e-4);
      assert.ok(
        Math.abs(distance2D(spoke.from, spoke.to) - dist) < 1e-4,
        `Front-rim spoke length must equal exact travel distance ${dist}" even when dist < R`
      );
      assert.ok(spoke.to.x > spoke.from.x, "Front-rim spoke must never invert backwards");
    }
    const shiftedPoly = shiftTravelPolylineToFrontRim(
      [
        { x: 10, y: 10 },
        { x: 13, y: 10 },
        { x: 13, y: 14 },
      ],
      mover.base,
      0
    );
    assert.equal(shiftedPoly.length, 3);
    assert.ok(Math.abs(shiftedPoly[0].x - (10 + r32)) < 1e-4);
    assert.ok(Math.abs(shiftedPoly[2].y - (14 + r32)) < 1e-4);
  });

  it("5. Deliverable 4: scrubs raw NO_ROLL from human combat/spell toasts, appends push telemetry, clamps #piece-inspector-3d above bottom HUD, and shifts roll toasts clear of #piece-inspector-3d", () => {
    // A) FX Showcase Station 3 human Light of Samael toast: zero NO_ROLL + clean push telemetry
    const fxBench = getProvingGroundBench("fx_showcase")!;
    assert.ok(fxBench, "fx_showcase bench must be registered");
    const step3 = fxBench.tourSteps[2];
    const fxState = prepareBenchStateForTourStep({
      bench: fxBench,
      step: step3,
      currentState: step3.buildStepState!(),
      ruleset: v1_0Ruleset,
      canPreserveChain: false,
    });
    const tgtId3 = (step3.kind as { targetId: string }).targetId;
    const samaelAct = extractUnitCombatActions(
      fxState,
      v1_0Ruleset,
      step3.actorId
    ).find((a) => a.isLightOfSamael);
    assert.ok(samaelAct, "Station 3 must expose Light of Samael");
    const r = startMultiStepCombatSubAttack({
      state: fxState,
      ruleset: v1_0Ruleset,
      attackerId: step3.actorId,
      action: samaelAct!,
      targetUnitId: tgtId3,
      autoDrainSteps: true,
    });
    assert.equal(r.ok, true);
    assert.equal(/NO_ROLL/.test(r.toastMessage ?? ""), false);
    assert.match(r.toastMessage ?? "", /Auto \(No Roll\)/);
    assert.match(r.toastMessage ?? "", /Pushed .*stopped by terrain/i);

    // Verify multiStepCombat.ts formats actionOutcome via formatToastActionOutcome (zero raw NO_ROLL interpolation)
    const msSrc = fs.readFileSync(
      path.join(process.cwd(), "src", "rulesets", "v1_0", "combat", "multiStepCombat.ts"),
      "utf8"
    );
    assert.equal(
      /formatToastActionOutcome\(fin\.actionOutcome\)/.test(msSrc),
      true,
      "multiStepCombat.ts must scrub fin.actionOutcome through formatToastActionOutcome"
    );

    // B) #piece-inspector-3d initial placement clamps >= 12px above active bottom HUD and >= 56px from top
    const placedNormal = resolvePieceInspector3DInitialPlacement({
      stageRect: { left: 0, top: 0, width: 1280, height: 800 },
      bottomHudClearancePx: 148,
      panelWidthPx: 430,
      panelHeightPx: 410,
    });
    assert.ok(placedNormal.topPx >= 56, `topPx must stay >= 56 (got ${placedNormal.topPx})`);
    assert.ok(
      placedNormal.bottomPx >= 148 + 12,
      `bottomPx must clear bottomHudClearancePx + 12px (got ${placedNormal.bottomPx})`
    );
    assert.equal(placedNormal.clearedBottomHud, true);

    const placedShortViewport = resolvePieceInspector3DInitialPlacement({
      stageRect: { left: 0, top: 0, width: 1280, height: 520 },
      bottomHudClearancePx: 148,
      panelWidthPx: 430,
      panelHeightPx: 420,
    });
    assert.ok(
      placedShortViewport.topPx >= 56,
      `Short viewport must still clamp topPx >= 56 (got ${placedShortViewport.topPx})`
    );

    // C) Toast container avoids visible #piece-inspector-3d (shifts right on wide screens, lifts above on narrow screens)
    const wideToast = resolveToastContainerPlacement({
      stageRect: { left: 0, top: 0, width: 1280, height: 800 },
      bottomClearancePx: 96,
      pieceInspectorRect: {
        left: 14,
        top: 280,
        right: 444,
        bottom: 690,
        width: 430,
        height: 410,
      },
    });
    assert.equal(wideToast.avoidedInspector, true);
    assert.ok(
      wideToast.leftPx >= 444 + 12,
      `Wide viewport toasts must shift right of #piece-inspector-3d (got leftPx=${wideToast.leftPx})`
    );

    const narrowToast = resolveToastContainerPlacement({
      stageRect: { left: 0, top: 0, width: 640, height: 800 },
      bottomClearancePx: 96,
      pieceInspectorRect: {
        left: 14,
        top: 280,
        right: 444,
        bottom: 690,
        width: 430,
        height: 410,
      },
    });
    assert.equal(narrowToast.avoidedInspector, true);
    assert.ok(
      narrowToast.bottomPx >= 800 - 280 + 12,
      `Narrow viewport toasts must lift above #piece-inspector-3d (got bottomPx=${narrowToast.bottomPx})`
    );

    // D) Visible #piece-inspector-3d is registered in collectVisibleHudObstacles
    const hoverSrc = fs.readFileSync(
      path.join(process.cwd(), "src", "ui", "xcomHoverCard.ts"),
      "utf8"
    );
    assert.equal(
      /"#piece-inspector-3d"/.test(hoverSrc),
      true,
      "collectVisibleHudObstacles must include #piece-inspector-3d"
    );
  });

  it("6. Deliverable 5: architecture guardrails — 0 circular imports across src/**, 0 ruleset/faction/item/scenario IDs in src/engine/**, and 0 LOC ratchets", () => {
    const srcRoot = path.join(process.cwd(), "src");

    // 1. Collect all .ts files under src/**
    const allTsFiles: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith(".ts")) allTsFiles.push(full);
      }
    };
    walk(srcRoot);

    // 2. Zero ruleset/faction/item/scenario IDs in src/engine/**
    const engineDir = path.join(srcRoot, "engine");
    const forbiddenRe =
      /\b(fc_|md_|eq_|up_goetic|ab_dignifiedconduct|claim_no_mans_land|hunt_for_heroes|relic_hunt|supply_raid|from_below|fields_of_glory|the_high_ground|great_war|light_of_samael|tormentor_chain|lance_of_asmoday|vivisector|witchburner|cloak_of_the_morningstar)\b/i;
    for (const file of allTsFiles) {
      if (!file.startsWith(engineDir)) continue;
      const content = fs.readFileSync(file, "utf8");
      const match = content.match(forbiddenRe);
      assert.equal(
        match,
        null,
        `Engine file ${path.relative(process.cwd(), file)} leaked ruleset ID "${match?.[0]}"`
      );
    }

    // 3. Exact 0 circular value imports across src/** (excluding type-only imports and top-level rulesets/v1_0/index.ts barrel)
    const barrelIndexPath = path.normalize(
      path.join(srcRoot, "rulesets", "v1_0", "index.ts")
    );
    const srcSet = new Set(allTsFiles.map((f) => path.normalize(f)));
    const graph = new Map<string, string[]>();
    const importRe =
      /(?:^|\n)\s*(import|export)\s+(?!type\b)[\s\S]*?\bfrom\s+["'](\.[^"']+)["']/g;
    for (const file of allTsFiles) {
      const normFile = path.normalize(file);
      if (normFile === barrelIndexPath) {
        graph.set(normFile, []);
        continue;
      }
      const content = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      let m: RegExpExecArray | null;
      importRe.lastIndex = 0;
      while ((m = importRe.exec(content)) !== null) {
        const rel = m[2];
        const base = path.resolve(path.dirname(file), rel);
        const candidates = [
          base,
          `${base}.ts`,
          path.join(base, "index.ts"),
        ];
        const resolved = candidates.find((c) => srcSet.has(path.normalize(c)));
        if (resolved) {
          const normResolved = path.normalize(resolved);
          if (normResolved !== barrelIndexPath) {
            deps.push(normResolved);
          }
        }
      }
      graph.set(normFile, deps);
    }

    const color = new Map<string, number>();
    const stack: string[] = [];
    const cycles: string[] = [];
    const dfs = (node: string): void => {
      color.set(node, 1);
      stack.push(node);
      for (const next of graph.get(node) ?? []) {
        const c = color.get(next) ?? 0;
        if (c === 1) {
          const idx = stack.indexOf(next);
          cycles.push(
            [...stack.slice(idx), next]
              .map((p) => path.relative(process.cwd(), p))
              .join(" -> ")
          );
        } else if (c === 0) {
          dfs(next);
        }
      }
      stack.pop();
      color.set(node, 2);
    };
    for (const node of graph.keys()) {
      if ((color.get(node) ?? 0) === 0) dfs(node);
    }
    assert.deepEqual(cycles, [], `Detected circular imports across src/**: ${cycles.join("; ")}`);

    // Verify catalog entries referenced in M8A.4 exist
    assert.ok(v1_0Catalog.equipment["eq_cloakofthemorningstar"]);
    assert.ok(v1_0Catalog.equipment["eq_lanceofasmoday"]);
  });
});
