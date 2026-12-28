import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { UnitProfile } from "../src/engine/types";
import {
  buildCombatPreviewContext,
  canCastDistinctSpell,
  evaluateActivationEconomy,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  filterCombatActionsForMenuGroup,
  getProvingGroundBench,
  listFactionProvingGroundBenches,
  listUnitKnownSpells,
  PROVING_GROUND_BENCHES,
  resolveCanonicalSpellId,
  spellUsesCastSpellAction,
  unitHasBulkyD3Charge,
  unitKnowsSpell,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  ActivationBar,
  canUseCustomSpellOption,
  shouldShowActivationSpellButton,
} from "../src/ui/activationBar";
import { prepareBenchStateForTourStep } from "../src/ui/benchTourBar";

const ruleset = v1_0Ruleset;

class MiniEl {
  tagName: string;
  id = "";
  className = "";
  innerHTML = "";
  textContent = "";
  value = "";
  disabled = false;
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: MiniEl[] = [];
  listeners = new Map<string, Array<(e: unknown) => void>>();
  classList = {
    set: new Set<string>(),
    add: (...t: string[]) => t.forEach((x) => this.classList.set.add(x)),
    remove: (...t: string[]) => t.forEach((x) => this.classList.set.delete(x)),
    toggle: (t: string, f?: boolean) => {
      const next = f === undefined ? !this.classList.set.has(t) : Boolean(f);
      if (next) this.classList.set.add(t);
      else this.classList.set.delete(t);
      return next;
    },
    contains: (t: string) => this.classList.set.has(t),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  appendChild(child: MiniEl): MiniEl {
    this.children.push(child);
    return child;
  }
  querySelector(): null {
    return null;
  }
  querySelectorAll(): MiniEl[] {
    return [];
  }
}

function makeTestProfile(overrides: Partial<UnitProfile>): UnitProfile {
  return {
    id: overrides.id ?? "u_test_1",
    code: overrides.code ?? "TST",
    name: overrides.name ?? "Test Unit",
    side: overrides.side ?? "south",
    modelId: overrides.modelId ?? "md_praetor",
    factionId: overrides.factionId ?? "fc_courtofthesevenheadedserpent",
    base: overrides.base ?? { kind: "round", mm: 50 },
    silhouetteHeight: overrides.silhouetteHeight ?? 2.3,
    move: overrides.move ?? 8,
    fly: overrides.fly ?? false,
    keywords: overrides.keywords ?? ["THE COURT", "DEMONIC", "ELITE"],
    stats: overrides.stats ?? { meleeDice: 2, rangedDice: 1, armour: 0 },
    loadout: overrides.loadout ?? {
      equipment: [],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    },
    ...(overrides.abilities ? { abilities: overrides.abilities } : {}),
    ...(overrides.purchasedUpgrades
      ? { purchasedUpgrades: overrides.purchasedUpgrades }
      : {}),
  };
}

describe("Milestone M6C.3 — Equipped-Only Cast Spell Filter & 7-Bench Subfaction Hole-Fill", () => {
  it("1. listUnitKnownSpells returns ONLY innate Warband-Entry spells and explicitly equipped spells (aliases, Koraktor cross-Sin, Craven Vassalage Pledged to Moloch) and NEVER passive Goetic Abilities", () => {
    // 1A. Innate spells by modelId
    const bareSorc = makeTestProfile({ modelId: "md_sorcerer" });
    assert.deepEqual(
      listUnitKnownSpells(bareSorc, ruleset.catalog).map((s) => s.id),
      ["up_goetic_burninginferno"]
    );

    const bareHk = makeTestProfile({ modelId: "md_hellknight" });
    assert.deepEqual(
      listUnitKnownSpells(bareHk, ruleset.catalog).map((s) => s.id),
      ["up_bloodmagic"]
    );

    const bareHunter = makeTestProfile({
      modelId: "md_hunterofthelefthandpath",
    });
    assert.deepEqual(
      listUnitKnownSpells(bareHunter, ruleset.catalog).map((s) => s.id),
      ["up_lefthandpath", "up_oraclebeastcloak", "up_shadowwalker"]
    );

    const bareWarlock = makeTestProfile({ modelId: "md_goeticwarlock" });
    assert.deepEqual(
      listUnitKnownSpells(bareWarlock, ruleset.catalog).map((s) => s.id),
      ["up_necroticgaze", "up_goeticportal"]
    );

    // 1B. Passive Goetic Abilities ONLY -> 0 known spells (no Daemonium Meridianum, Infernal Challenge, Wounded Pride, Body of Gold, Shroud of Balak)
    const passiveOnlyPraetor = makeTestProfile({
      modelId: "md_praetor",
      loadout: {
        equipment: [{ id: "eq_shroudofbalak", name: "Shroud of Balak" }],
        abilities: [{ id: "ab_goeticmagick", name: "Goetic Magick" }],
        upgrades: [
          { id: "up_goetic_sloth_daemoniummeridianum", name: "Daemonium Meridianum" },
          { id: "up_infernalchallenge", name: "Infernal Challenge" },
          { id: "up_woundedpride", name: "Wounded Pride" },
          { id: "up_goetic_greed_bodyofgold", name: "Body of Gold" },
          { id: "up_goetic_pride_prouddefiance", name: "Proud Defiance" },
          { id: "up_shroudofbalak", name: "Shroud of Balak" },
        ],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    assert.deepEqual(
      listUnitKnownSpells(passiveOnlyPraetor, ruleset.catalog),
      [],
      "Passive Goetic Abilities must produce 0 known spells"
    );

    // 1C. Legacy / TC aliases + Koraktor cross-Sin equipped spells resolve canonically
    const koraktorSorc = makeTestProfile({
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      loadout: {
        equipment: [
          {
            id: "eq_koraktorthegreattomeofhell",
            name: "Koraktor, the Great Tome of Hell",
          },
        ],
        abilities: [],
        upgrades: [
          { id: "up_blackheart", name: "Black Heart" },
          { id: "up_goetic_sloth_entropysarrow", name: "Entropy's Arrow" },
          { id: "up_lightofsamael", name: "Light of Samael" },
        ],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    assert.deepEqual(
      listUnitKnownSpells(koraktorSorc, ruleset.catalog).map((s) => s.id),
      [
        "up_goetic_burninginferno",
        "up_goetic_greed_blackheart",
        "up_entropysarrow",
        "up_goetic_pride_lightofsamael",
      ]
    );
    assert.equal(
      resolveCanonicalSpellId("up_goetic_sloth_entropysarrow", ruleset.catalog),
      "up_entropysarrow"
    );
    assert.equal(
      resolveCanonicalSpellId("up_woundedpride", ruleset.catalog),
      null
    );

    // 1D. Craven Vassalage (Pledged to Moloch) grants bonus Burning Inferno; Pledged to Leviathan does NOT
    const molochKnight = makeTestProfile({
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
      loadout: {
        equipment: [],
        abilities: [],
        upgrades: [
          {
            id: "up_cravenvassalage",
            name: "Craven Vassalage (Pledged to Moloch)",
          },
        ],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    assert.equal(
      unitKnowsSpell(molochKnight, ruleset.catalog, "up_goetic_burninginferno"),
      true
    );

    const leviathanKnight = makeTestProfile({
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
      loadout: {
        equipment: [],
        abilities: [],
        upgrades: [
          {
            id: "up_cravenvassalage",
            name: "Craven Vassalage (Pledged to Leviathan)",
          },
        ],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    assert.equal(
      unitKnowsSpell(leviathanKnight, ruleset.catalog, "up_goetic_burninginferno"),
      false
    );
  });

  it("2. enforces Shroud of Balak [0/2] strictly on Cast Spell ACTION spells (never reactive/modifier spells) and gates Custom Spell... to Blank Sandbox or Referee Override", () => {
    const slothState = getProvingGroundBench("sloth_6c")!.buildState();
    const sr = slothState.rosters.south.profiles.find((p) => p.code === "SR")!;
    const ppr = slothState.rosters.south.profiles.find((p) => p.code === "PPR")!;

    const store = new EngineStore(ruleset);
    store.replaceMatchState(slothState);
    store.startUnitActivation({
      unitId: sr.id,
      moveAllowanceInches: sr.move,
      dashAllowanceInches: 0,
    });

    const srEcon = evaluateActivationEconomy(store.getState(), ruleset, sr.id)!;
    assert.deepEqual(
      srEcon.knownSpells.map((s) => s.id),
      [
        "up_goetic_burninginferno",
        "up_goetic_greed_blackheart",
        "up_blessingoftheserpentmoon",
        "up_rainingblood",
      ],
      "[SR] must ONLY know its innate Burning Inferno + equipped Black Heart, Blessing of the Serpent Moon & Raining Blood (no Entropy's Arrow or Charm of Acedia)"
    );

    // Cast Spell ACTION spells get Shroud of Balak [0/2]; reactive/modifier spells stay [0/1]
    const bi = srEcon.knownSpells.find((s) => s.id === "up_goetic_burninginferno")!;
    const rb = srEcon.knownSpells.find((s) => s.id === "up_rainingblood")!;
    const bh = srEcon.knownSpells.find((s) => s.id === "up_goetic_greed_blackheart")!;
    const sm = srEcon.knownSpells.find((s) => s.id === "up_blessingoftheserpentmoon")!;
    assert.equal(bi.usesCastSpellAction, true);
    assert.equal(bi.maxCastsPerActivation, 2);
    assert.equal(rb.usesCastSpellAction, true);
    assert.equal(rb.maxCastsPerActivation, 2);
    assert.equal(bh.usesCastSpellAction, false);
    assert.equal(bh.maxCastsPerActivation, 1);
    assert.equal(sm.usesCastSpellAction, false);
    assert.equal(sm.maxCastsPerActivation, 1);

    // Casting reactive Black Heart does NOT consume the Shroud of Balak Cast Spell ACTION double-cast allowance
    const afterReactive = canCastDistinctSpell(
      ["up_goetic_greed_blackheart", "up_goetic_burninginferno"],
      "up_goetic_burninginferno",
      true
    );
    assert.equal(afterReactive.allowed, true);
    assert.equal(afterReactive.maxAllowed, 2);
    assert.equal(spellUsesCastSpellAction("up_blessingoftheserpentmoon"), false);
    assert.equal(spellUsesCastSpellAction("up_bloodmagic"), false);
    assert.equal(spellUsesCastSpellAction("up_oraclebeastcloak"), false);
    assert.equal(spellUsesCastSpellAction("up_shadowwalker"), false);
    assert.equal(spellUsesCastSpellAction("up_goetic_burninginferno"), true);

    // CombatPanel spell actions match strictly unit-owned offensive spells
    const srSpellActs = filterCombatActionsForMenuGroup(
      extractUnitCombatActions(store.getState(), ruleset, sr.id),
      "spell"
    );
    const srSpellSourceIds = new Set(srSpellActs.map((a) => a.sourceId));
    assert.deepEqual(
      [...srSpellSourceIds].sort(),
      ["up_goetic_burninginferno", "up_rainingblood"]
    );

    // Passive-only ELITE [PPR] (only Wounded Pride) has 0 known spells & hidden ✦ Spell during match/bench
    store.endUnitActivation();
    store.startUnitActivation({
      unitId: ppr.id,
      moveAllowanceInches: ppr.move,
      dashAllowanceInches: ppr.move,
    });
    const pprEcon = evaluateActivationEconomy(store.getState(), ruleset, ppr.id)!;
    assert.equal(pprEcon.knownSpells.length, 0);
    assert.equal(
      canUseCustomSpellOption({ hasMatchConfig: true, refereeOverride: false }),
      false
    );
    assert.equal(
      shouldShowActivationSpellButton(pprEcon, { allowCustomSpell: false }),
      false
    );
    assert.equal(
      canUseCustomSpellOption({ hasMatchConfig: true, refereeOverride: true }),
      true
    );
    assert.equal(
      shouldShowActivationSpellButton(pprEcon, { allowCustomSpell: true }),
      true
    );
    assert.equal(
      canUseCustomSpellOption({ hasMatchConfig: false, refereeOverride: false }),
      true
    );

    // Verify rendered ActivationBar HTML hides Custom Spell... in Proving Grounds and shows it with Referee Override
    const prevDoc = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new MiniEl(tag),
    };
    try {
      const stage = new MiniEl("div") as unknown as HTMLElement;
      store.endUnitActivation();
      store.startUnitActivation({
        unitId: sr.id,
        moveAllowanceInches: sr.move,
        dashAllowanceInches: 0,
      });
      const bar = new ActivationBar(stage, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });
      // Open spell popover directly via private helper on rendered instance
      (bar as unknown as { openSpellPopover: (id: string) => void }).openSpellPopover(
        sr.id
      );
      const htmlBench = (bar as unknown as { rootEl: MiniEl }).rootEl.innerHTML;
      assert.equal(
        htmlBench.includes('value="__custom__"'),
        false,
        "Custom Spell... must be hidden on active match / Proving Grounds when Referee Override is OFF"
      );
      assert.equal(htmlBench.includes("up_entropysarrow"), false);
      assert.equal(htmlBench.includes("up_goetic_sloth_charmofacedia"), false);
      assert.match(htmlBench, /Burning Inferno[^<]*\[0\/2\]/);
      assert.match(htmlBench, /Raining Blood[^<]*\[0\/2\]/);
      assert.match(htmlBench, /Black Heart[^<]*\[0\/1\]/);
      assert.match(htmlBench, /Blessing of the Serpent Moon[^<]*\[0\/1\]/);

      // Enable Referee Override -> Custom Spell... appears
      store.toggleRefereeOverride();
      bar.refresh();
      const htmlRef = (bar as unknown as { rootEl: MiniEl }).rootEl.innerHTML;
      assert.equal(
        htmlRef.includes('value="__custom__"'),
        true,
        "Custom Spell... must appear when Referee Override is enabled"
      );
    } finally {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
    }
  });

  it("3. verifies live mechanics across all newly filled subfaction groups (Envy, Abyssinia, Kingdom of Alba, Heretic Naval Raiders & Drowned Choir) and 100% catalog subfaction coverage", () => {
    // 3A. Court — The Black Klismos of Envy: 3+ Sin Envious Fury (+1D) & exact known spells (Blood Magic + Coveted Position)
    const courtBench = getProvingGroundBench("sloth_6c")!;
    const courtBase = courtBench.buildState();
    const envyStep = courtBench.tourSteps.find(
      (s) => s.id === "court_envy_fury_potestas"
    )!;
    assert.equal(envyStep.subfactionGroup, "The Black Klismos of Envy");
    const envyState = prepareBenchStateForTourStep({
      bench: courtBench,
      step: envyStep,
      currentState: courtBase,
      ruleset,
      canPreserveChain: false,
    });
    const ehkProfile = envyState.rosters.south.profiles.find(
      (p) => p.id === envyStep.actorId
    )!;
    assert.deepEqual(
      listUnitKnownSpells(ehkProfile, ruleset.catalog).map((s) => s.id),
      ["up_bloodmagic", "up_covetedposition"]
    );
    const envyAct = extractUnitCombatActions(
      envyState,
      ruleset,
      envyStep.actorId
    ).find((a) => a.sourceId === "eq_hellblade")!;
    const envyPrev = buildCombatPreviewContext({
      state: envyState,
      ruleset,
      attackerId: envyStep.actorId,
      action: envyAct,
      targetUnitId:
        envyStep.kind.type === "melee" ? envyStep.kind.targetId : undefined,
    })!;
    assert.equal(envyPrev.legality.legal, true);
    assert.ok(
      envyPrev.actionModifiers.some(
        (m) => /Envious Fury/i.test(m.label) && m.value === 1
      ),
      "Envy Hell Knight with 3 Sin must gain +1D Envious Fury"
    );

    // 3B. New Antioch — Abyssinia (Blessed Psalm + Shotel Bypass Shield) & Kingdom of Alba (Lochaber Axe Reiver Legacy/Rampant Charge + Celtic Machine Armour D6" Charge)
    const naBench = getProvingGroundBench("new_antioch_5f")!;
    const naBase = naBench.buildState();

    const psalmStep = naBench.tourSteps.find(
      (s) => s.id === "na5f_hw_blessed_psalm"
    )!;
    assert.equal(
      psalmStep.subfactionGroup,
      "Expeditionary Forces of Abyssinia"
    );
    const psalmState = prepareBenchStateForTourStep({
      bench: naBench,
      step: psalmStep,
      currentState: naBase,
      ruleset,
      canPreserveChain: false,
    });
    const hwSpecials = extractUnitSpecialActions(
      psalmState,
      ruleset,
      psalmStep.actorId
    );
    assert.ok(
      hwSpecials.some((a) => a.actionId === "blessed_psalm" && a.enabled),
      "Standing Abyssinian Holy Warrior [HW] must have enabled Blessed Psalm"
    );

    const shotelStep = naBench.tourSteps.find(
      (s) => s.id === "na5f_hw_shotel_shield"
    )!;
    const shotelState = prepareBenchStateForTourStep({
      bench: naBench,
      step: shotelStep,
      currentState: naBase,
      ruleset,
      canPreserveChain: false,
    });
    const shotelAct = extractUnitCombatActions(
      shotelState,
      ruleset,
      shotelStep.actorId
    ).find((a) => a.sourceId === "eq_shotel")!;
    const shotelPrev = buildCombatPreviewContext({
      state: shotelState,
      ruleset,
      attackerId: shotelStep.actorId,
      action: shotelAct,
      targetUnitId:
        shotelStep.kind.type === "melee" ? shotelStep.kind.targetId : undefined,
    })!;
    assert.equal(shotelPrev.legality.legal, true);
    assert.equal(
      shotelPrev.targetDefense?.netInjuryOnNormal.netFlatMod,
      -1,
      "Shotel must bypass Trench Shield -1 Armour on [N_SHD] (-2 -> -1)"
    );

    const albaMeleeStep = naBench.tourSteps.find(
      (s) => s.id === "na5f_alba_lochaber_melee"
    )!;
    assert.equal(
      albaMeleeStep.subfactionGroup,
      "Kingdom of Alba Assault Detachment"
    );
    const albaMeleeState = prepareBenchStateForTourStep({
      bench: naBench,
      step: albaMeleeStep,
      currentState: naBase,
      ruleset,
      canPreserveChain: false,
    });
    const lochAct = extractUnitCombatActions(
      albaMeleeState,
      ruleset,
      albaMeleeStep.actorId
    ).find((a) => a.sourceId === "eq_lochaberaxe")!;
    assert.equal(
      lochAct.parsed.hasHeavy,
      false,
      "Alba Reiver Legacy must strip HEAVY from Lochaber Axe"
    );
    const lochPrev = buildCombatPreviewContext({
      state: albaMeleeState,
      ruleset,
      attackerId: albaMeleeStep.actorId,
      action: lochAct,
      targetUnitId:
        albaMeleeStep.kind.type === "melee"
          ? albaMeleeStep.kind.targetId
          : undefined,
    })!;
    assert.equal(lochPrev.legality.legal, true);
    assert.equal(
      lochPrev.actionModifiers.some((m) => /Defended Obstacle/i.test(m.label)),
      false,
      "Alba Rampant Charge must ignore Defended Obstacle penalty"
    );

    const amhProfile = naBase.rosters.south.profiles.find(
      (p) => p.code === "AMH"
    )!;
    assert.equal(
      unitHasBulkyD3Charge(amhProfile, ruleset.catalog, naBase),
      false,
      "Alba Celtic Machine Armour must NOT suffer D3\" Bulky charge reduction"
    );

    // 3C. Heretic Legions — Naval Raiders (Fade + Shark Tooth Boarding Axe) & Drowned Choir (A Wretched Chorus + Dread Harmony / 12" Mounting Madness)
    const hBench = getProvingGroundBench("heretic_5h")!;
    const hBase = hBench.buildState();

    const fadeStep = hBench.tourSteps.find((s) => s.id === "h5h_aby_fade")!;
    assert.equal(fadeStep.subfactionGroup, "Heretic Naval Raiders");
    const fadeState = prepareBenchStateForTourStep({
      bench: hBench,
      step: fadeStep,
      currentState: hBase,
      ruleset,
      canPreserveChain: false,
    });
    const abySpecials = extractUnitSpecialActions(
      fadeState,
      ruleset,
      fadeStep.actorId
    );
    assert.ok(
      abySpecials.some((a) => a.actionId === "fade" && a.enabled),
      "Abyssal Commando [ABY] in Water Marsh must have enabled Fade ACTION"
    );

    const sharkStep = hBench.tourSteps.find(
      (s) => s.id === "h5h_nrr_shark_axe"
    )!;
    const sharkState = prepareBenchStateForTourStep({
      bench: hBench,
      step: sharkStep,
      currentState: hBase,
      ruleset,
      canPreserveChain: false,
    });
    const nrrSpecials = extractUnitSpecialActions(
      sharkState,
      ruleset,
      sharkStep.actorId
    );
    assert.ok(
      nrrSpecials.some((a) => a.actionId === "blood_frenzy" && a.enabled),
      "Heretic Raider [NRR] near Bloodied [N_BLD3] must have enabled Blood Frenzy (Shark Tooth Talisman)"
    );

    const chorusStep = hBench.tourSteps.find(
      (s) => s.id === "h5h_dwr_chorus_melee"
    )!;
    assert.equal(chorusStep.subfactionGroup, "The Drowned Choir");
    const chorusState = prepareBenchStateForTourStep({
      bench: hBench,
      step: chorusStep,
      currentState: hBase,
      ruleset,
      canPreserveChain: false,
    });
    const dwrAct = extractUnitCombatActions(
      chorusState,
      ruleset,
      chorusStep.actorId
    ).find((a) => a.sourceId === "eq_trenchclub")!;
    const chorusPrev = buildCombatPreviewContext({
      state: chorusState,
      ruleset,
      attackerId: chorusStep.actorId,
      action: dwrAct,
      targetUnitId:
        chorusStep.kind.type === "melee" ? chorusStep.kind.targetId : undefined,
    })!;
    assert.equal(chorusPrev.legality.legal, true);
    assert.ok(
      chorusPrev.actionModifiers.some(
        (m) => /Wretched Chorus/i.test(m.label) && m.value === 1
      ),
      "Drowned Choir Wretched [DWR] within 8\" of [DCH]/[LCH] must receive +1D A Wretched Chorus"
    );

    const dreadStep = hBench.tourSteps.find(
      (s) => s.id === "h5h_nchoir_dread_hymns"
    )!;
    const dreadState = prepareBenchStateForTourStep({
      bench: hBench,
      step: dreadStep,
      currentState: hBase,
      ruleset,
      canPreserveChain: false,
    });
    const dreadEcon = evaluateActivationEconomy(
      dreadState,
      ruleset,
      dreadStep.actorId
    )!;
    assert.equal(
      dreadEcon.isRollForcedRisky,
      true,
      "[N_CHOIR] within 8\" of Leviathal Chorus [LCH] must have Dread Harmony forced Risky"
    );
    const nChoirAct = extractUnitCombatActions(
      dreadState,
      ruleset,
      dreadStep.actorId
    ).find((a) => a.sourceId === "eq_trenchclub")!;
    const dreadPrev = buildCombatPreviewContext({
      state: dreadState,
      ruleset,
      attackerId: dreadStep.actorId,
      action: nChoirAct,
      targetUnitId:
        dreadStep.kind.type === "melee" ? dreadStep.kind.targetId : undefined,
    })!;
    assert.ok(
      dreadPrev.actionModifiers.some(
        (m) => /Unholy Hymns/i.test(m.label) && m.value === -1
      ),
      "[N_CHOIR] within 12\" of [DCH] Mounting Madness must suffer Unholy Hymns -1D"
    );

    // 3D. Blank boot, 7 benches / 38 groups / 113 steps & 100% catalog subfaction coverage invariant
    const blank = createBlankMatchState(ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    const factionBenches = listFactionProvingGroundBenches();
    assert.equal(factionBenches.length, 7);
    assert.equal(
      factionBenches.reduce((s, b) => s + b.tourSteps.length, 0),
      113
    );
    assert.ok(PROVING_GROUND_BENCHES.length >= 7);

    // Every single catalog faction/subfaction has an exact matching subfactionGroup header across the 7 benches
    const normGroup = (raw: string): string =>
      raw
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/^the\s+/, "")
        .trim();
    const allBenchGroups = new Set(
      factionBenches.flatMap((b) =>
        b.tourSteps.map((s) => normGroup(s.subfactionGroup))
      )
    );
    for (const fac of Object.values(ruleset.catalog.factions)) {
      assert.equal(
        allBenchGroups.has(normGroup(fac.name)),
        true,
        `Catalog faction "${fac.name}" (${fac.id}) must have a dedicated subfactionGroup across the 7 benches`
      );
    }
  });
});
