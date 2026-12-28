import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  baseSupportRadiusInWorldDir,
  computeUnitCoverHugContacts,
  evaluateTargetCover25D,
} from "../src/engine/geometry";
import {
  autoDeployRemainingUnits,
  buildScenarioCanvasOverlaySpec,
  clampPointToDeploymentBounds,
  deployUnitFromBench,
  getEligibleBenchUnitsForCurrentStep,
  initializeScenarioMatch,
  resolveDzChoiceAndStartDeployment,
  validateDeploymentPlacement,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { Point2D, Side, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  getScenarioDescriptor,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { runHeadlessFuzzMatch } from "../src/rulesets/v1_0/matchFuzzer";

function makeRectPoly(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function makeUnitProfile(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  baseMm?: number;
  keywords?: string[];
}): UnitProfile {
  const mm = opts.baseMm ?? 32;
  const kws = opts.keywords ?? [];
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name,
    unitType: opts.name,
    side: opts.side,
    base: { kind: "round", mm },
    silhouetteHeight: mm >= 50 ? 2.2 : 1.5,
    move: 6,
    fly: false,
    keywords: kws,
    auras: [],
    stats: { rangedDice: 0, meleeDice: 0, armour: 0 },
    loadout: {
      equipment: [],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: kws.map((k) => ({ id: `kw_${k.toLowerCase()}`, name: k })),
    },
  };
}

describe("Milestone 4D: Solid DZ Bounds Clamp, Two-Stage INFILTRATOR Queue & Crater Interior Cover", () => {
  it("1. hard-clamps a 50mm non-Infiltrator flush at the 6\" DZ line (OVER 0.00\") and still flags terrain/unit overlaps at the clamped spot", () => {
    const descriptor = getScenarioDescriptor("claim_no_mans_land");
    const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
    const praetor = makeUnitProfile({
      id: "s_pr",
      code: "PR",
      name: "Praetor",
      side: "south",
      baseMm: 50,
    });
    const infil = makeUnitProfile({
      id: "s_in",
      code: "IN",
      name: "Hunter",
      side: "south",
      baseMm: 32,
      keywords: ["INFILTRATOR"],
    });
    const northTrooper = makeUnitProfile({
      id: "n_1",
      code: "N1",
      name: "North Trooper",
      side: "north",
      baseMm: 25,
    });

    const impassablePillar: TerrainPiece = {
      id: "t_pillar",
      label: "Stone Pillar",
      presetId: "landmark",
      floorZ: 4,
      blockingZ: 4,
      tags: ["impassable", "blocking", "cover", "landmark"],
      points: makeRectPoly(23, 4, 2, 2),
    };

    initializeScenarioMatch(state, v1_0Ruleset, descriptor, {
      board: { width: 36, height: 36 },
      matchConfig: {
        scenarioId: "claim_no_mans_land",
        scenarioName: descriptor.name,
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        seed: 101,
        controllers: { south: "human", north: "human" },
      },
      terrain: [impassablePillar],
      deploymentZones: [
        {
          id: "dz_south",
          side: "south",
          label: 'South DZ (6")',
          points: makeRectPoly(0, 0, 36, 6),
        },
        {
          id: "dz_north",
          side: "north",
          label: 'North DZ (6")',
          points: makeRectPoly(0, 30, 36, 6),
        },
      ],
      scenarioMarkers: [],
      southRoster: { name: "South", profiles: [praetor, infil] },
      northRoster: { name: "North", profiles: [northTrooper] },
    });
    resolveDzChoiceAndStartDeployment(state, v1_0Ruleset, descriptor);

    // Move cursor far into No Man's Land (y = 14.0") -> 50mm Praetor rim clamps flush against y = 6.0" DZ line!
    const clamped = clampPointToDeploymentBounds(state, praetor, { x: 12, y: 14.0 });
    const supY = baseSupportRadiusInWorldDir(0, praetor.base, { x: 0, y: 1 });
    assert.ok(
      clamped.y + supY <= 6.0 + 1e-6,
      `50mm rim (${clamped.y + supY}) must never cross 6.0" DZ line`
    );
    assert.ok(
      6.0 - (clamped.y + supY) < 0.005,
      `50mm rim must sit flush against 6.0" DZ line (gap=${6.0 - (clamped.y + supY)})`
    );

    // Overlay ghost uses the clamped position and reports FLUSH (0.00") and valid === true
    const ghostOverlay = buildScenarioCanvasOverlaySpec(
      state,
      v1_0Ruleset,
      descriptor,
      {
        kind: "deploy_unit",
        unitId: praetor.id,
        side: "south",
        allowInfiltrateBand: false,
      },
      { x: 12, y: 15.0 }
    );
    assert.ok(ghostOverlay?.deployGhost);
    assert.equal(ghostOverlay.deployGhost.valid, true);
    assert.equal(ghostOverlay.deployGhost.center.y, clamped.y);
    assert.ok(
      (ghostOverlay.deployGhost.dzRimContact?.gapInches ?? 99) >= 0 &&
        (ghostOverlay.deployGhost.dzRimContact?.gapInches ?? 99) <= 0.005,
      `Expected FLUSH (0.00") rim contact, got ${ghostOverlay.deployGhost.dzRimContact?.gapInches}`
    );

    // Cursor directly above impassable pillar at x = 24, y = 14 -> clamps onto pillar at y ≈ 5.015 and flags INVALID overlap!
    const blockedOverlay = buildScenarioCanvasOverlaySpec(
      state,
      v1_0Ruleset,
      descriptor,
      {
        kind: "deploy_unit",
        unitId: praetor.id,
        side: "south",
        allowInfiltrateBand: false,
      },
      { x: 24, y: 14.0 }
    );
    assert.ok(blockedOverlay?.deployGhost);
    assert.equal(
      blockedOverlay.deployGhost.valid,
      false,
      "Clamped spot overlapping impassable terrain must still be flagged illegal"
    );

    // Clamping a normal-mode Infiltrator extends to y = 12.0" (+6" band)
    const infilClamped = clampPointToDeploymentBounds(
      state,
      infil,
      { x: 12, y: 20.0 },
      { allowInfiltratorBand: true, infiltratorBandInches: 6 }
    );
    const infilSupY = baseSupportRadiusInWorldDir(0, infil.base, { x: 0, y: 1 });
    assert.ok(infilClamped.y + infilSupY <= 12.0 + 1e-6);
    assert.ok(12.0 - (infilClamped.y + infilSupY) < 0.005);

    // Exact clamped spot passes strict validateDeploymentPlacement
    const validRes = validateDeploymentPlacement(state, v1_0Ruleset, descriptor, {
      unitId: praetor.id,
      x: clamped.x,
      y: clamped.y,
    });
    assert.equal(validRes.ok, true);
  });

  it("2. enforces two-stage v1.1 INFILTRATOR deploy-last ordering across unequal warbands (8 vs 13) and keeps matchFuzzer green", () => {
    const descriptor = getScenarioDescriptor("claim_no_mans_land");
    const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });

    // South: 13 total models (11 standard + 2 Infiltrators)
    const southProfiles: UnitProfile[] = [
      ...Array.from({ length: 11 }, (_, i) =>
        makeUnitProfile({
          id: `s_std_${i + 1}`,
          code: `S${i + 1}`,
          name: `South Std ${i + 1}`,
          side: "south",
          baseMm: 25,
        })
      ),
      makeUnitProfile({
        id: "s_inf_1",
        code: "SI1",
        name: "South Infil 1",
        side: "south",
        baseMm: 32,
        keywords: ["INFILTRATOR"],
      }),
      makeUnitProfile({
        id: "s_inf_2",
        code: "SI2",
        name: "South Infil 2",
        side: "south",
        baseMm: 32,
        keywords: ["INFILTRATOR"],
      }),
    ];

    // North: 8 total models (6 standard + 2 Infiltrators)
    const northProfiles: UnitProfile[] = [
      ...Array.from({ length: 6 }, (_, i) =>
        makeUnitProfile({
          id: `n_std_${i + 1}`,
          code: `N${i + 1}`,
          name: `North Std ${i + 1}`,
          side: "north",
          baseMm: 25,
        })
      ),
      makeUnitProfile({
        id: "n_inf_1",
        code: "NI1",
        name: "North Infil 1",
        side: "north",
        baseMm: 32,
        keywords: ["INFILTRATOR"],
      }),
      makeUnitProfile({
        id: "n_inf_2",
        code: "NI2",
        name: "North Infil 2",
        side: "north",
        baseMm: 32,
        keywords: ["INFILTRATOR"],
      }),
    ];

    initializeScenarioMatch(state, v1_0Ruleset, descriptor, {
      board: { width: 36, height: 36 },
      matchConfig: {
        scenarioId: "claim_no_mans_land",
        scenarioName: descriptor.name,
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        seed: 202,
        controllers: { south: "human", north: "human" },
      },
      terrain: [],
      deploymentZones: [
        {
          id: "dz_south",
          side: "south",
          label: 'South DZ (6")',
          points: makeRectPoly(0, 0, 36, 6),
        },
        {
          id: "dz_north",
          side: "north",
          label: 'North DZ (6")',
          points: makeRectPoly(0, 30, 36, 6),
        },
      ],
      scenarioMarkers: [],
      southRoster: { name: "South (13)", profiles: southProfiles },
      northRoster: { name: "North (8)", profiles: northProfiles },
    });
    resolveDzChoiceAndStartDeployment(state, v1_0Ruleset, descriptor);

    // Step through ALL 21 placements manually to verify exact Rulebook p. 77 order!
    const placedLog: Array<{ side: Side; wave: string; unitId: string; isInfil: boolean }> = [];
    let southIdx = 0;
    let northIdx = 0;
    while (state.scenarioState?.phase === "deployment") {
      const step = getEligibleBenchUnitsForCurrentStep(state, v1_0Ruleset, descriptor);
      assert.ok(step && step.units.length > 0);

      // In Stage 1, NO Infiltrator may ever appear in step.units
      if (step.wave === "standard") {
        assert.equal(
          step.units.some((u) => u.id.includes("_inf_")),
          false,
          `Stage 1 must never allow deploying an Infiltrator (side=${step.side})`
        );
      }

      const unit = step.units[0];
      const isInfil = unit.id.includes("_inf_");
      const slotIdx = step.side === "south" ? southIdx++ : northIdx++;
      const x = 2 + (slotIdx % 10) * 3.2;
      const y =
        step.side === "south"
          ? isInfil
            ? 10.0
            : slotIdx >= 10
            ? 4.5
            : 2.0
          : isInfil
          ? 26.0
          : slotIdx >= 10
          ? 31.5
          : 34.0;
      const res = deployUnitFromBench(state, v1_0Ruleset, descriptor, {
        unitId: unit.id,
        x,
        y,
        useNormalFallback: isInfil,
      });
      assert.equal(res.ok, true, res.ok ? "" : `Failed deploying ${unit.id}: ${res.reason}`);
      placedLog.push({ side: step.side, wave: step.wave, unitId: unit.id, isInfil });
    }

    assert.equal(placedLog.length, 21);
    // First 17 placements MUST all be non-Infiltrators (11 South + 6 North)
    const stage1 = placedLog.slice(0, 17);
    const stage2 = placedLog.slice(17);
    assert.equal(
      stage1.every((e) => !e.isInfil && e.wave === "standard"),
      true,
      "All 17 non-Infiltrators across both sides must deploy before ANY Infiltrator"
    );
    assert.equal(
      stage2.every((e) => e.isInfil && e.wave === "infiltrator"),
      true,
      "All 4 Infiltrators must deploy last in Stage 2"
    );
    // South placed the last non-Infiltrator (because South had 11 vs North 6), so North MUST deploy the first Infiltrator!
    assert.equal(stage1[stage1.length - 1].side, "south");
    assert.equal(
      stage2[0].side,
      "north",
      "Rulebook p. 77: opponent of side that placed final non-Infiltrator must deploy first Infiltrator"
    );
    assert.deepEqual(
      stage2.map((e) => e.side),
      ["north", "south", "north", "south"],
      "Stage 2 must alternate Infiltrators starting with North"
    );

    // Also verify autoDeployRemainingUnits obeys identical Stage 1 -> Stage 2 order
    const autoState = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
    initializeScenarioMatch(autoState, v1_0Ruleset, descriptor, {
      board: { width: 36, height: 36 },
      matchConfig: {
        scenarioId: "claim_no_mans_land",
        scenarioName: descriptor.name,
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        seed: 203,
        controllers: { south: "human", north: "ai" },
      },
      terrain: [],
      deploymentZones: [
        {
          id: "dz_south",
          side: "south",
          label: 'South DZ (6")',
          points: makeRectPoly(0, 0, 36, 6),
        },
        {
          id: "dz_north",
          side: "north",
          label: 'North DZ (6")',
          points: makeRectPoly(0, 30, 36, 6),
        },
      ],
      scenarioMarkers: [],
      southRoster: { name: "South (13)", profiles: structuredClone(southProfiles) },
      northRoster: { name: "North (8)", profiles: structuredClone(northProfiles) },
    });
    resolveDzChoiceAndStartDeployment(autoState, v1_0Ruleset, descriptor);
    autoDeployRemainingUnits(autoState, v1_0Ruleset, descriptor);
    const order = autoState.scenarioState!.deployment!.placedOrderUnitIds;
    assert.equal(order.length, 21);
    assert.equal(
      order.slice(0, 17).every((id) => !id.includes("_inf_")),
      true,
      "autoDeployRemainingUnits must place all non-Infiltrators before any Infiltrator"
    );
    assert.equal(
      order.slice(17).every((id) => id.includes("_inf_")),
      true,
      "autoDeployRemainingUnits must place all Infiltrators last"
    );

    // Match Fuzzer regression check (Sloth vs Heretic with Infiltrators)
    const fuzz = runHeadlessFuzzMatch({
      seed: 4404,
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      southPresetId: "court_sloth_800",
      northPresetId: "heretic_legion_800",
      verifyReplayParity: true,
    });
    assert.equal(fuzz.ok, true, `Match fuzzer failed: ${fuzz.failureReason ?? ""}`);
  });

  it("3. craters grant 0 Cover when standing outside touching the outer rim, and grant Cover when standing inside the crater", () => {
    const store = new EngineStore(v1_0Ruleset);
    const craterIds = store.spawnTerrainPrefab("shell_crater", {
      center: { x: 18, y: 18 },
    });
    assert.equal(craterIds.length, 1);
    const crater = store.getState().terrain.find((t) => t.id === craterIds[0])!;
    assert.ok(crater, "shell_crater piece must spawn");
    assert.ok(
      crater.tags.includes("interior_cover_only"),
      "shell_crater must be tagged interior_cover_only"
    );

    const shooter = makeUnitProfile({
      id: "shooter",
      code: "SH",
      name: "Shooter",
      side: "north",
      baseMm: 32,
    });
    const defender = makeUnitProfile({
      id: "defender",
      code: "DF",
      name: "Defender",
      side: "south",
      baseMm: 32,
    });

    const shooterState = { x: 18, y: 26, z: 0, rot: 180, markers: {}, flags: [] };

    // A) Defender standing OUTSIDE the 4" crater touching its outer south rim (radius ~2.0", base radius ~0.63" -> center at y = 15.2")
    const outsideRimState = { x: 18, y: 15.2, z: 0, rot: 0, markers: {}, flags: [] };
    const covOutside = evaluateTargetCover25D({
      observerProfile: shooter,
      observerState: shooterState,
      targetProfile: defender,
      targetState: outsideRimState,
      terrain: [crater],
      statusFlags: v1_0Ruleset.statusFlags,
      contactToleranceInches: 0.5,
      minHeightInches: 0.5,
      infiniteHeightTags: v1_0Ruleset.los.infiniteHeightTags,
    });
    assert.equal(
      covOutside.hasCover,
      false,
      "Model standing OUTSIDE a crater touching its outer rim must NOT gain Cover"
    );
    const hugOutside = computeUnitCoverHugContacts({
      unitProfile: defender,
      unitPos: outsideRimState,
      terrain: [crater],
      contactToleranceInches: 0.5,
      minHeightInches: 0.5,
      infiniteHeightTags: v1_0Ruleset.los.infiniteHeightTags,
    });
    assert.equal(
      hugOutside.length,
      0,
      "Deployment / cover-hug preview must NOT show green 🛡 COVER when standing outside a crater"
    );

    // B) Defender standing INSIDE the crater (center at x = 18, y = 18) -> hunkered inside lip -> GRANTS Cover!
    const insideCraterState = { x: 18, y: 18, z: 0, rot: 0, markers: {}, flags: [] };
    const covInside = evaluateTargetCover25D({
      observerProfile: shooter,
      observerState: shooterState,
      targetProfile: defender,
      targetState: insideCraterState,
      terrain: [crater],
      statusFlags: v1_0Ruleset.statusFlags,
      contactToleranceInches: 0.5,
      minHeightInches: 0.5,
      infiniteHeightTags: v1_0Ruleset.los.infiniteHeightTags,
    });
    assert.equal(
      covInside.hasCover,
      true,
      "Model standing INSIDE a crater (>50% base / center inside) must gain Cover"
    );
    const hugInside = computeUnitCoverHugContacts({
      unitProfile: defender,
      unitPos: insideCraterState,
      terrain: [crater],
      contactToleranceInches: 0.5,
      minHeightInches: 0.5,
      infiniteHeightTags: v1_0Ruleset.los.infiniteHeightTags,
    });
    assert.ok(
      hugInside.length >= 1,
      "Deployment / cover-hug preview must show 🛡 COVER when hunkered inside a crater"
    );

    // C) Verify burning_hellfire_crater and difficult_mud_shellscrape behave identically (0 Cover outside, Cover inside)
    for (const prefabId of ["burning_hellfire_crater", "difficult_mud_shellscrape"]) {
      const subStore = new EngineStore(v1_0Ruleset);
      const ids = subStore.spawnTerrainPrefab(prefabId, { center: { x: 18, y: 18 } });
      const piece = subStore.getState().terrain.find((t) => t.id === ids[0])!;
      assert.ok(piece, `${prefabId} must spawn`);
      const outPos = { x: 18, y: 14.9, z: 0, rot: 0, markers: {}, flags: [] };
      const inPos = { x: 18, y: 18, z: 0, rot: 0, markers: {}, flags: [] };
      assert.equal(
        evaluateTargetCover25D({
          observerProfile: shooter,
          observerState: shooterState,
          targetProfile: defender,
          targetState: outPos,
          terrain: [piece],
          statusFlags: v1_0Ruleset.statusFlags,
        }).hasCover,
        false,
        `${prefabId} must NOT grant Cover outside its rim`
      );
      assert.equal(
        evaluateTargetCover25D({
          observerProfile: shooter,
          observerState: shooterState,
          targetProfile: defender,
          targetState: inPos,
          terrain: [piece],
          statusFlags: v1_0Ruleset.statusFlags,
        }).hasCover,
        true,
        `${prefabId} must grant Cover when standing inside`
      );
    }
  });
});
