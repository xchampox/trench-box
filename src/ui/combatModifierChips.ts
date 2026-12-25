import { formatSignedInt } from "../engine/dice";
import type {
  AffectedTargetInjuryPreview,
  CombatPreviewContext,
  TargetDefenseProfile,
  UnitCombatActionOption,
} from "../rulesets/v1_0";

export type ModifierChipTone = "pos" | "neg" | "warn" | "neutral" | "bloodbath";

export interface ModifierChip {
  label: string;
  tone: ModifierChipTone;
  /** Concise rule-provenance tooltip explaining where the modifier comes from and why it triggered. */
  tooltip: string;
  /** Numeric flat Injury modifier delta (defined ONLY for flat Injury contributors). */
  flatDelta?: number;
  /** Legacy alias kept in sync with `tooltip`. */
  title?: string;
}

function makeModifierChip(input: {
  label: string;
  tone: ModifierChipTone;
  tooltip: string;
  flatDelta?: number;
}): ModifierChip {
  const cleanTip = input.tooltip.trim() || input.label;
  return {
    label: input.label,
    tone: input.tone,
    tooltip: cleanTip,
    title: cleanTip,
    ...(input.flatDelta !== undefined ? { flatDelta: input.flatDelta } : {}),
  };
}

/**
 * Resolves a concise rule-provenance tooltip for any `🎯 HIT` Action modifier chip.
 */
export function resolveHitModifierTooltip(
  rawLabel: string,
  value: number,
  preview?: CombatPreviewContext | null
): string {
  const clean = stripRedundantDiceParen(rawLabel);
  const signed = `${formatSignedInt(value)} DICE`;
  const low = clean.toLowerCase();

  if (low === "ranged stat") {
    return `Ranged Characteristic: model's innate Ranged stat (${signed} to Ranged Attack Success Rolls).`;
  }
  if (low === "melee stat") {
    return `Melee Characteristic: model's innate Melee stat (${signed} to Melee Attack Success Rolls).`;
  }
  if (low.startsWith("weapon (")) {
    const wpn = clean.slice(8, -1).trim();
    return `${wpn}: intrinsic weapon Attack modifier (${signed} to Attack Success Rolls).`;
  }
  if (
    preview?.action.appliedAmmo &&
    low === preview.action.appliedAmmo.chipLabel.toLowerCase()
  ) {
    const ammo = preview.action.appliedAmmo;
    return `${ammo.chipLabel} (AMMUNITION): confers ${ammo.conferredKeyword} (${signed} to Ranged Attack Success Rolls).`;
  }
  if (/alchemical\s+ammo/i.test(clean)) {
    return `Alchemical Ammunition (AMMUNITION): grants ${signed} to Ranged Attack Success Rolls.`;
  }
  if (/marksmanship of the iron wall/i.test(clean)) {
    return `Marksmanship of the Iron Wall (Iron Sultanate): Elevated Ranged Attack from ≥ 3.0" above target grants +2 DICE instead of +1 DICE.`;
  }
  if (/sniper'?s\s+nest/i.test(clean)) {
    return `Sniper's Nest: Elevated Ranged Attack from ≥ 3.0" above target grants +2 DICE instead of +1 DICE.`;
  }
  if (/^elevated\b/i.test(clean)) {
    return `Elevated Position: attacker stands ≥ 3.0" above target (${signed} to Ranged Attack Success Rolls).`;
  }
  if (/ophidian inversion \(long range\)/i.test(clean)) {
    return `Ophidian Rifle: Long Range penalty is inverted into ${signed} to Ranged Attack Success Rolls.`;
  }
  if (/ophidian inversion \(cover\)/i.test(clean)) {
    return `Ophidian Rifle: target's Cover penalty is inverted into ${signed} to Ranged Attack Success Rolls.`;
  }
  if (/^long range\b/i.test(clean)) {
    return `Long Range: target is beyond half of the weapon's maximum Range (${signed} to Ranged Attack Success Rolls).`;
  }
  if (/^cover\b/i.test(clean)) {
    return `Cover: target is protected by intervening Cover terrain or COVER keyword (${signed} to Ranged Attack Success Rolls).`;
  }
  if (/defended obstacle/i.test(clean)) {
    return `Defended Obstacle: fighting across low cover terrain (≤ 0.5" gap) inflicts ${signed} on Melee Attack Success Rolls.`;
  }
  if (/shooting into melee|engaged/i.test(clean)) {
    return `Engaged / Shooting into Melee: target is engaged in Melee (${signed}; shots risk 50% friendly redirect).`;
  }
  if (/attacker down/i.test(clean)) {
    return `Down: attacking model is currently Down (${signed} to Action Success Rolls).`;
  }
  if (/off-hand/i.test(clean)) {
    return `Off-Hand Weapon: second 1-handed Melee Weapon swing suffers ${signed} to Attack Success Rolls.`;
  }
  if (/diving charge/i.test(clean)) {
    return `Diving Charge: charged down from ≥ 3.0" elevation into Melee (${signed} to Melee Attack Success Rolls).`;
  }
  if (/^fear\b/i.test(clean)) {
    return `FEAR: non-FEAR attacker fighting a FEAR-causing enemy in Melee suffers ${signed}.`;
  }
  if (/block \(vs charge\)/i.test(clean)) {
    return `BLOCK: defender's Polearm / defensive reach penalizes a charging attacker by ${signed}.`;
  }
  if (/shell-shocked/i.test(clean)) {
    return `Shell-shocked: shaken condition inflicts ${signed} on Action Success Rolls.`;
  }
  if (/silent \(behind cover\)/i.test(clean)) {
    return `Silent (Silenced Pistol): shooting from behind Cover grants ${signed} to Ranged Attack Success Rolls.`;
  }
  if (/aim action/i.test(clean)) {
    return `Aim ACTION (Sniper Priest / New Antioch): grants ${signed} to Ranged Attack Success Rolls this Activation.`;
  }
  if (/short-range marksmanship/i.test(clean)) {
    return `Short-Range Marksmanship (New Antioch): Ranged Attacks at Short Range gain ${signed}.`;
  }
  if (/compound eyes helmet/i.test(clean)) {
    return `Compound Eyes Helmet (Black Grail): grants ${signed} to Ranged Attack Success Rolls.`;
  }
  if (/urn of bitter ashes/i.test(clean)) {
    return `Urn of Bitter Ashes (Black Grail): enemy attacks within 3" suffer ${signed}.`;
  }
  if (/tapeworm throng/i.test(clean)) {
    return `Tapeworm Throng (Black Grail): Short-Range Ranged Attacks against this model suffer ${signed}.`;
  }
  if (/temporal fugue/i.test(clean)) {
    return `Temporal Fugue (Observer): incoming attacks suffer ${signed} to Hit.`;
  }
  if (/glorious light/i.test(clean)) {
    return `Glorious Light (Court of the Seven-Headed Serpent): attacks targeting this model suffer ${signed}.`;
  }
  if (/black heart/i.test(clean)) {
    return `Black Heart (1 Sin): Court power spent to add ${signed} to this Attack Success Roll.`;
  }
  if (/blood spent on attacker/i.test(clean)) {
    return `Opponent Blood Spend: opponent spent Blood Markers on the attacker for ${signed} to this Success Roll.`;
  }
  if (/infection spent on attacker/i.test(clean)) {
    return `Opponent Infection Spend: opponent spent Infection Markers on the attacker for ${signed} to this Success Roll.`;
  }
  if (/attacker blessing/i.test(clean)) {
    return `Blessing Spend: attacker spent friendly Blessing Markers for ${signed} to this Success Roll.`;
  }
  if (/champion \(2nd cleave\)/i.test(clean)) {
    return `Champion (CLEAVE 2): second melee swing suffers ${signed} to Attack Success Rolls.`;
  }
  if (/brought to heel/i.test(clean)) {
    return `Restraining Muzzle (Brought to Heel): modifies Yoke Fiend Attack Success Roll by ${signed}.`;
  }
  if (/slothful \(target activated\)/i.test(clean)) {
    return `Slothful: bonus ${signed} against a target that has already activated this Turn.`;
  }
  if (/manual dice mod/i.test(clean)) {
    return `Manual Action Modifier: tabletop override adding ${signed} to the Action Success Roll.`;
  }
  return `${clean}: active Attack Success Roll modifier (${signed}).`;
}

/**
 * Resolves a concise rule-provenance tooltip for any `🩸 INJURY` dice modifier chip.
 */
export function resolveInjuryModifierTooltip(
  rawLabel: string,
  value: number,
  action?: UnitCombatActionOption | null
): string {
  const clean = stripRedundantDiceParen(rawLabel);
  const signed = `${formatSignedInt(value)} INJURY DICE`;
  const low = clean.toLowerCase();

  if (/^duck\b/i.test(clean)) {
    return 'Infernal Bomb — Duck: Target touching >= 0.5" cover terrain between itself and the blast point suffers -1 INJURY DICE';
  }
  if (/melee vs down/i.test(clean)) {
    return `Target Down: Melee Attacks against a Down enemy gain +1 INJURY DICE.`;
  }
  if (/undead fortitude/i.test(clean)) {
    return `Undead Fortitude (Black Grail): incoming non-FIRE, non-Critical Injury Rolls suffer -1 INJURY DICE.`;
  }
  if (/^corpulent\b/i.test(clean)) {
    return `Corpulent (Black Grail): incoming Injury Rolls against this model suffer -2 INJURY DICE.`;
  }
  if (/ballistic box armour/i.test(clean)) {
    return `Ballistic Box Armour (New Antioch): reduces incoming SHRAPNEL Injury Rolls by -1 INJURY DICE.`;
  }
  if (/mubarizun/i.test(clean)) {
    return `Mubarizun (Iron Sultanate): gains +1 INJURY DICE against TOUGH targets.`;
  }
  if (/punishing millstones|weighted with sin|blessed millstone/i.test(clean)) {
    return `Blessed Millstone / Punishing Millstones (Trench Pilgrims): bonus INJURY DICE (${signed}) against Down targets.`;
  }
  if (/artificial life/i.test(clean)) {
    return `Artificial Life: non-Critical Injury Rolls against this ARTIFICIAL model suffer -1 INJURY DICE.`;
  }
  if (/lesser mark of cain/i.test(clean)) {
    return `Lesser Mark of Cain: incoming Injury Rolls against this model suffer -1 INJURY DICE.`;
  }
  if (/plague-ridden flesh/i.test(clean)) {
    return `Plague-Ridden Flesh (Black Grail): incoming Injury Rolls suffer -2 INJURY DICE.`;
  }
  if (/abiotic life/i.test(clean)) {
    return `Abiotic Life: reduces GAS Injury Rolls against this model by -1 INJURY DICE.`;
  }
  if (/alchemist armour/i.test(clean)) {
    return `Alchemist Armour (Iron Sultanate): reduces incoming FIRE and GAS Injury Rolls by -1 INJURY DICE.`;
  }
  if (/elemental resistance/i.test(clean)) {
    return `Elemental Resistance (Iron Sultanate): reduces incoming FIRE and GAS Injury Rolls by -1 INJURY DICE.`;
  }
  if (/martyr penitent/i.test(clean)) {
    return `Martyr Penitent (Trench Pilgrims): incoming Injury Rolls suffer -1 INJURY DICE.`;
  }
  if (/trenchant defense|trenchant galero/i.test(clean)) {
    return `Trenchant Galero (Trench Pilgrims): reduces incoming BLAST Injury Rolls by -1 INJURY DICE.`;
  }
  if (/holy smoke/i.test(clean)) {
    return `Holy Smoke (New Antioch): reduces incoming Injury Rolls by -1 INJURY DICE.`;
  }
  if (/finish the fallen/i.test(clean)) {
    return `Finish the Fallen (New Antioch): grants +1 INJURY DICE against Down targets.`;
  }
  if (/martyrdom pills/i.test(clean)) {
    return `Martyrdom Pills: reduces incoming Injury Rolls by -1 INJURY DICE while active.`;
  }
  if (/blood magic/i.test(clean)) {
    return `Blood Magic (1 Sin): Court power adds +1 INJURY DICE to hits from this attack.`;
  }
  if (/infernal challenge/i.test(clean)) {
    return `Infernal Challenge (Court): grants +1 INJURY DICE against TOUGH targets.`;
  }
  if (/shotgun long range/i.test(clean)) {
    return `Shotgun at Long Range: suffers -1 INJURY DICE beyond half maximum Range.`;
  }
  if (/tungsten-orichalcum/i.test(clean)) {
    return `Tungsten-Orichalcum Shot (Short Range): gains +1 INJURY DICE at Short Range.`;
  }
  if (/fell arrows/i.test(clean)) {
    return `Fell Arrows (Bow of Lethe): adds +2 INJURY DICE to this attack's Injury Roll.`;
  }
  if (/seething heat/i.test(clean)) {
    return `Seething Heat (Desecrated Saint): FIRE Injury Rolls within 8" gain +1 INJURY DICE.`;
  }
  if (/echo of his word/i.test(clean)) {
    return `Echo of His Word (Ammunition Sacrament): grants +1 INJURY DICE on Ranged Attacks.`;
  }
  if (low.startsWith("weapon (")) {
    const wpn = clean.slice(8, -1).trim();
    return `${wpn}: weapon profile Injury modifier (${signed}).`;
  }
  if (action && low.includes(action.shortLabel.toLowerCase())) {
    return `${clean}: weapon/ability Injury Roll modifier (${signed}).`;
  }
  return `${clean}: active Injury Roll dice modifier (${signed}).`;
}

function resolveFlatInjuryTooltip(
  label: string,
  delta: number,
  explicitSource?: string
): string {
  const signed = formatSignedInt(delta);
  if (/armour \(impervious\)/i.test(label)) {
    return explicitSource
      ? `IMPERVIOUS Armour (${signed} to Injury Roll; cannot be bypassed by IGNORE ARMOUR): ${explicitSource}.`
      : `IMPERVIOUS Armour (${signed} to Injury Roll; cannot be bypassed by IGNORE ARMOUR).`;
  }
  if (/shield \(impervious\)/i.test(label)) {
    return explicitSource
      ? `IMPERVIOUS Shield (${signed} to Injury Roll; cannot be bypassed by IGNORE ARMOUR): ${explicitSource}.`
      : `IMPERVIOUS Shield (${signed} to Injury Roll; cannot be bypassed by IGNORE ARMOUR).`;
  }
  if (/^armour\b/i.test(label)) {
    return explicitSource
      ? `Target Armour (${signed} flat Injury modifier): ${explicitSource}.`
      : `Target Armour (${signed} flat Injury modifier).`;
  }
  if (/^shield\b/i.test(label)) {
    return explicitSource
      ? `Target Shield (${signed} flat Injury modifier): ${explicitSource}.`
      : `Target Shield (${signed} flat Injury modifier).`;
  }
  if (/^ap\b/i.test(label)) {
    return explicitSource
      ? `${explicitSource}: reduces target's active Armour modifier by ${Math.abs(delta)} (${signed} to Injury Roll).`
      : `ARMOUR PIERCING: reduces target's active Armour modifier by ${Math.abs(delta)} (${signed} to Injury Roll).`;
  }
  if (/armour cap/i.test(label)) {
    return `Armour Cap: total negative Injury modifier is capped at the maximum allowed armour value (${signed} adjustment).`;
  }
  if (/serpent moon/i.test(label)) {
    return `Serpent Moon (Court Reaction): defender reaction modifies the Injury Roll by ${signed}.`;
  }
  if (/manual flat/i.test(label)) {
    return `Manual Flat Injury Modifier: tabletop override adding ${signed} to the Injury Roll total.`;
  }
  if (explicitSource) {
    return `${label} (${signed} flat Injury modifier): ${explicitSource}.`;
  }
  return `${label}: flat Injury Roll modifier (${signed}).`;
}

export interface PartitionedCombatModifiers {
  hitChips: ModifierChip[];
  injuryChips: ModifierChip[];
  /** Subset of `injuryChips` carrying an exact numeric flat Injury delta. */
  flatInjuryChips: ModifierChip[];
  /** Guaranteed to equal `netFlatMod` whenever `effectiveDefense` is present. */
  flatInjurySum: number;
  netFlatMod: number;
}

export function stripRedundantDiceParen(label: string): string {
  return label
    .replace(/\s*\(\s*[+-−]?\d+\s*(?:INJURY\s+)?(?:DICE|INJD|D)\s*\)\s*$/i, "")
    .trim();
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface ParsedArmourBucket {
  kind: "armour" | "shield" | "impervious_armour" | "impervious_shield";
  label: string;
  value: number;
  sources: string[];
}

function parseArmourAndShieldEntries(
  rawLabels: readonly string[],
  dropNonImpervious: boolean
): ParsedArmourBucket[] {
  const buckets = new Map<ParsedArmourBucket["kind"], ParsedArmourBucket>();
  let penaltyPool = 0;
  const penaltySources: string[] = [];

  const addBucket = (
    kind: ParsedArmourBucket["kind"],
    label: string,
    value: number,
    src: string
  ): void => {
    const existing = buckets.get(kind);
    if (existing) {
      existing.value += value;
      existing.sources.push(src);
    } else {
      buckets.set(kind, { kind, label, value, sources: [src] });
    }
  };

  for (const raw of rawLabels) {
    if (/bypassed by shotel/i.test(raw) || /penetrating gaze/i.test(raw)) {
      continue;
    }
    const m = raw.match(/^(.*?)\s*\(\s*([+-]?\d+)\s*(?:,\s*(IMPERVIOUS))?\s*\)\s*$/i);
    if (!m) continue;
    const rawName = m[1].trim();
    const val = Number.parseInt(m[2], 10);
    if (!Number.isFinite(val) || val === 0) continue;
    const isImp = Boolean(m[3]);
    const isShield = /\bshield\b|\bbuckler\b/i.test(rawName);

    if (/^campaign armour penalty$/i.test(rawName) && val > 0) {
      penaltyPool += val;
      penaltySources.push(raw);
      continue;
    }

    if (isImp) {
      if (isShield) {
        addBucket("impervious_shield", "Shield (IMPERVIOUS)", val, raw);
      } else {
        addBucket("impervious_armour", "Armour (IMPERVIOUS)", val, raw);
      }
    } else {
      if (isShield) {
        addBucket("shield", "Shield", val, raw);
      } else {
        addBucket("armour", "Armour", val, raw);
      }
    }
  }

  // Apply Campaign Armour Penalty cleanly against non-IMPERVIOUS armour first, then shield
  if (penaltyPool > 0) {
    const order: ParsedArmourBucket["kind"][] = [
      "armour",
      "shield",
      "impervious_armour",
      "impervious_shield",
    ];
    for (const k of order) {
      if (penaltyPool <= 0) break;
      const b = buckets.get(k);
      if (!b || b.value >= 0) continue;
      const reduce = Math.min(penaltyPool, -b.value);
      b.value += reduce;
      penaltyPool -= reduce;
      b.sources.push(...penaltySources);
    }
  }

  const orderedKinds: ParsedArmourBucket["kind"][] = [
    "armour",
    "shield",
    "impervious_armour",
    "impervious_shield",
  ];
  const out: ParsedArmourBucket[] = [];
  for (const k of orderedKinds) {
    if (dropNonImpervious && (k === "armour" || k === "shield")) continue;
    const b = buckets.get(k);
    if (!b || b.value === 0) continue;
    out.push(b);
  }
  return out;
}

/**
 * Builds itemized, deduplicated tabletop flat Injury modifier chips whose signed
 * `flatDelta` values are mathematically guaranteed to sum to
 * `defense.netInjuryOnNormal.netFlatMod` (zero `"Net Flat"` strings).
 */
export function buildFlatInjuryModifierChips(
  defense: TargetDefenseProfile,
  opts?: { skipManualFlat?: boolean }
): { chips: ModifierChip[]; sum: number; netFlatMod: number } {
  const chips: ModifierChip[] = [];
  const meta = defense.flatInjuryPresentation;
  const netFlatMod = meta
    ? meta.netFlatMod
    : defense.netInjuryOnNormal.netFlatMod;
  const rawUncappedTotal = meta
    ? meta.rawUncappedTotal
    : defense.netInjuryOnNormal.rawUncappedTotal;
  const wasCappedAtArmourCap = meta
    ? meta.wasCappedAtArmourCap
    : defense.netInjuryOnNormal.wasCappedAtArmourCap;

  const pushFlat = (label: string, delta: number, title?: string): void => {
    const rounded = Math.round(delta);
    if (rounded === 0) return;
    chips.push(
      makeModifierChip({
        label: `${label} ${formatSignedInt(rounded)}`,
        tone: rounded > 0 ? "pos" : "neg",
        flatDelta: rounded,
        tooltip: resolveFlatInjuryTooltip(label, rounded, title),
      })
    );
  };

  if (meta) {
    const dropNonImp =
      meta.ignoreArmourNormal || meta.nonImperviousNegatedByPenetratingGaze;
    const armourBuckets = parseArmourAndShieldEntries(
      meta.armourLabels,
      dropNonImp
    );
    let armourSum = 0;
    for (const b of armourBuckets) {
      pushFlat(b.label, b.value, b.sources.join(" + "));
      armourSum += b.value;
    }

    // Reconcile any unexpected gap between parsed armour labels and activeArmourBeforeAp
    const armourDelta = meta.activeArmourBeforeAp - armourSum;
    if (armourDelta !== 0) {
      pushFlat(
        meta.ignoreArmourNormal && meta.imperviousArmourMod < 0
          ? "Armour (IMPERVIOUS)"
          : "Armour",
        armourDelta
      );
    }

    if (meta.effectiveApApplied > 0) {
      if (meta.apSourceAmmoId === "eq_armourpiercingbullets") {
        pushFlat("AP Bullets", meta.effectiveApApplied, "Armour-Piercing Bullets (ARMOUR PIERCING)");
      } else if (meta.apSourceAmmoId === "eq_corrosiveammunition") {
        const rounded = Math.round(meta.effectiveApApplied);
        chips.push(
          makeModifierChip({
            label: `AP ${formatSignedInt(rounded)} (Corrosive Ammo)`,
            tone: "pos",
            flatDelta: rounded,
            tooltip: resolveFlatInjuryTooltip(
              "AP",
              rounded,
              "Corrosive Ammunition (ARMOUR PIERCING)"
            ),
          })
        );
      } else if (meta.apSourceLabel) {
        const rounded = Math.round(meta.effectiveApApplied);
        chips.push(
          makeModifierChip({
            label: `AP ${formatSignedInt(rounded)} (${meta.apSourceLabel})`,
            tone: "pos",
            flatDelta: rounded,
            tooltip: resolveFlatInjuryTooltip(
              "AP",
              rounded,
              `${meta.apSourceLabel} (ARMOUR PIERCING)`
            ),
          })
        );
      } else {
        pushFlat("AP", meta.effectiveApApplied, "ARMOUR PIERCING");
      }
    }

    for (const wt of meta.weaponFlatTerms) {
      pushFlat(wt.label, wt.value, wt.title);
    }

    if (meta.defenderReactionFlatMod !== 0) {
      pushFlat("Serpent Moon", meta.defenderReactionFlatMod);
    }

    if (!opts?.skipManualFlat && meta.manualFlatMod !== 0) {
      pushFlat("Manual Flat", meta.manualFlatMod);
    }
  } else {
    // Fallback when a synthetic preview omits `flatInjuryPresentation`
    const armourBuckets = parseArmourAndShieldEntries(
      defense.armourSplit.labels,
      defense.netInjuryOnNormal.survivingArmourMod === 0 &&
        defense.armourSplit.totalArmourBeforeIgnore < 0
    );
    let armourSum = 0;
    for (const b of armourBuckets) {
      armourSum += b.value;
    }
    const targetSurviving = defense.netInjuryOnNormal.survivingArmourMod;
    if (armourSum === targetSurviving) {
      for (const b of armourBuckets) {
        pushFlat(b.label, b.value, b.sources.join(" + "));
      }
    } else if (targetSurviving !== 0) {
      pushFlat("Armour", targetSurviving);
    }
  }

  let runningSum = chips.reduce((acc, c) => acc + (c.flatDelta ?? 0), 0);
  const residual = netFlatMod - runningSum;
  if (residual !== 0) {
    if (wasCappedAtArmourCap && residual === netFlatMod - rawUncappedTotal) {
      pushFlat(
        "Armour Cap",
        residual,
        "Capped at maximum negative Injury modifier"
      );
    } else {
      pushFlat("Injury Mod", residual);
    }
    runningSum += residual;
  }

  return { chips, sum: runningSum, netFlatMod };
}

/**
 * Formats a concise, human-readable flat Injury summary for tooltips (zero `"Net Flat"`).
 */
export function formatFlatInjurySummary(
  defense: TargetDefenseProfile | null | undefined
): string {
  if (!defense) return "Base flat +0";
  const { chips } = buildFlatInjuryModifierChips(defense);
  if (chips.length === 0) return "Base flat +0";
  return chips.map((c) => c.label).join(", ");
}

/**
 * Partitions all active combat preview modifiers into two crisp tabletop buckets:
 * - `hitChips` (`🎯 HIT` — To-Hit / Success Roll)
 * - `injuryChips` (`🩸 INJURY` — Injury Roll dice + itemized flat contributors)
 */
export function partitionCombatModifiers(
  preview: CombatPreviewContext,
  opts?: { activeTarget?: AffectedTargetInjuryPreview | null }
): PartitionedCombatModifiers {
  const { action, legality } = preview;
  const activeTarget = opts?.activeTarget ?? null;
  const effectiveDefense = activeTarget
    ? activeTarget.defense
    : preview.targetDefense;

  const hitChips: ModifierChip[] = [];
  const injuryChips: ModifierChip[] = [];

  // ── 🎯 HIT (To-Hit / Success Roll) ────────────────────────────────────────
  for (const m of preview.actionModifiers) {
    hitChips.push(
      makeModifierChip({
        label: `${stripRedundantDiceParen(m.label)} ${formatSignedInt(m.value)}D`,
        tone: m.value > 0 ? "pos" : "neg",
        tooltip: resolveHitModifierTooltip(m.label, m.value, preview),
      })
    );
  }
  if (preview.taediumIsOn) {
    hitChips.push(
      makeModifierChip({
        label: `⚡ Taedium +${preview.taediumSinGain} Sin (RISKY)`,
        tone: "warn",
        tooltip: `Taedium Operandi (Court of Sloth): converts this normal Action Roll into a RISKY Action to gain +${preview.taediumSinGain} SIN MARKER(s).`,
      })
    );
  }
  if (
    action.isRangedAttack &&
    legality.isLongRange &&
    !action.isOphidianRifle &&
    (preview.effectiveIgnoreLongRange || action.parsed.hasIgnoreLongRange)
  ) {
    hitChips.push(
      makeModifierChip({
        label: "Ignore Long Range",
        tone: "pos",
        tooltip:
          "IGNORE LONG RANGE: weapon or passive ability negates the -1 DICE Long Range penalty.",
      })
    );
  }
  if (action.parsed.blastRadiusInches > 0) {
    hitChips.push(
      makeModifierChip({
        label: `BLAST ${action.parsed.blastRadiusInches}"`,
        tone: "warn",
        tooltip: `BLAST ${action.parsed.blastRadiusInches}": hits all models within ${action.parsed.blastRadiusInches}" of the impact point (plus friendly/melee splash rules).`,
      })
    );
  }
  if (action.parsed.hasScatter) {
    hitChips.push(
      makeModifierChip({
        label: "SCATTER",
        tone: "neutral",
        tooltip:
          "SCATTER: on a missed Attack Roll, impact point scatters (7 − Roll)\" (5\" on a 2; non-FUMBLE) before checking hits.",
      })
    );
  }

  // ── 🩸 INJURY (Injury Roll Dice + Itemized Flat Modifiers) ────────────────
  if (activeTarget) {
    const mods = activeTarget.clampedModifiers;
    if (mods.spendTargetBlood > 0) {
      injuryChips.push(
        makeModifierChip({
          label: `+${mods.spendTargetBlood} Blood`,
          tone: "pos",
          tooltip: `Target Blood Spend: spending ${mods.spendTargetBlood} Blood Marker(s) adds +${mods.spendTargetBlood} INJURY DICE.`,
        })
      );
    }
    if ((mods.spendTargetInfection ?? 0) > 0) {
      injuryChips.push(
        makeModifierChip({
          label: `+${mods.spendTargetInfection} Infect`,
          tone: "pos",
          tooltip: `Target Infection Spend: spending ${mods.spendTargetInfection} Infection Marker(s) adds +${mods.spendTargetInfection} INJURY DICE.`,
        })
      );
    }
    if (mods.useBloodbath) {
      injuryChips.push(
        makeModifierChip({
          label: "🩸 Bloodbath",
          tone: "bloodbath",
          tooltip:
            "BLOODBATH: rolls 3D6 (4D6 with DEADLY) and sums all kept dice for the Injury Roll.",
        })
      );
    }
    if (mods.spendTargetBlessings > 0) {
      injuryChips.push(
        makeModifierChip({
          label: `-${mods.spendTargetBlessings} Bless`,
          tone: "neg",
          tooltip: `Target Blessing Spend: defender spends ${mods.spendTargetBlessings} Blessing Marker(s) for -${mods.spendTargetBlessings} INJURY DICE.`,
        })
      );
    }
    if (mods.manualInjuryDiceMod !== 0) {
      injuryChips.push(
        makeModifierChip({
          label: `${formatSignedInt(mods.manualInjuryDiceMod)} InjD`,
          tone: mods.manualInjuryDiceMod > 0 ? "pos" : "neg",
          tooltip: `Manual Injury Dice Modifier: tabletop override (${formatSignedInt(
            mods.manualInjuryDiceMod
          )} INJURY DICE).`,
        })
      );
    }
  }

  let flatInjuryChips: ModifierChip[] = [];
  let flatInjurySum = 0;
  let netFlatMod = 0;
  let hasNumericApChip = false;

  if (effectiveDefense) {
    if (effectiveDefense.meltArmourActive) {
      injuryChips.push(
        makeModifierChip({
          label: "Melt Armour (Set 6)",
          tone: "pos",
          tooltip:
            "Melt Armour: sets one Injury die directly to 6 before resolving the Injury Roll.",
        })
      );
    }
    if (effectiveDefense.infernalStrikeDeadly) {
      injuryChips.push(
        makeModifierChip({
          label: "Infernal Strike (DEADLY 3D6)",
          tone: "pos",
          tooltip:
            "Infernal Strike (DEADLY): direct impact rolls 3D6 and adds all three dice together for the Injury Roll.",
        })
      );
    }
    if (effectiveDefense.muradDirectDeadly) {
      injuryChips.push(
        makeModifierChip({
          label: "Echoing Blast (DEADLY 3D6)",
          tone: "pos",
          tooltip:
            "M.U.R.A.D. Bombard — Echoing Blast (DEADLY): direct hit rolls 3D6 and adds all three dice together for the Injury Roll.",
        })
      );
    }
    if (effectiveDefense.infernalBombDuckApplied) {
      injuryChips.push(
        makeModifierChip({
          label: "Duck (-1 InjD)",
          tone: "neg",
          tooltip:
            'Infernal Bomb — Duck: Target touching >= 0.5" cover terrain between itself and the blast point suffers -1 INJURY DICE',
        })
      );
    }
    for (const im of effectiveDefense.injuryModifiers) {
      if (activeTarget && im.label === "Manual Injury Dice") continue;
      if (
        effectiveDefense.infernalBombDuckApplied &&
        /^duck\b/i.test(im.label)
      ) {
        continue;
      }
      injuryChips.push(
        makeModifierChip({
          label: `${stripRedundantDiceParen(im.label)} ${formatSignedInt(
            im.value
          )} InjD`,
          tone: im.value > 0 ? "pos" : "neg",
          tooltip: resolveInjuryModifierTooltip(im.label, im.value, action),
        })
      );
    }

    const flatResult = buildFlatInjuryModifierChips(effectiveDefense);
    flatInjuryChips = flatResult.chips;
    flatInjurySum = flatResult.sum;
    netFlatMod = flatResult.netFlatMod;
    hasNumericApChip = flatInjuryChips.some(
      (c) => /^AP(?:\s+Bullets)?\s+\+\d+/i.test(c.label)
    );
  }

  // 3-Sin Burning Inferno IGNORE ARMOUR applies ONLY on a direct enemy model target (or scatter onto base),
  // never on a Ground Point aim or secondary splash victim card.
  const showBi3DirectIgnore = Boolean(
    action.isBurningInferno &&
      (action.sinCostFixed ?? 0) >= 3 &&
      Boolean(preview.targetUnit) &&
      (activeTarget ? activeTarget.getsDirectOrScatterBaseHitBonus : true)
  );
  if (action.parsed.hasIgnoreArmour || showBi3DirectIgnore) {
    injuryChips.push(
      makeModifierChip({
        label: showBi3DirectIgnore ? "IGNORE ARMOUR (Direct)" : "IGNORE ARMOUR",
        tone: "pos",
        tooltip: showBi3DirectIgnore
          ? "Burning Inferno (3 Sin, Direct Hit): ignores all non-IMPERVIOUS Armour and Shield modifiers on direct hit."
          : "IGNORE ARMOUR: bypasses all non-IMPERVIOUS Armour and Shield modifiers on the Injury Roll.",
      })
    );
  }
  if (action.parsed.armourPiercingCount > 0 && !hasNumericApChip) {
    const apSrcLabel =
      action.appliedAmmo?.addedArmourPiercing && action.appliedAmmo.chipLabel
        ? action.appliedAmmo.ammoId === "eq_armourpiercingbullets"
          ? "AP Bullets (ARMOUR PIERCING)"
          : `${action.appliedAmmo.chipLabel} (AP)`
        : "ARMOUR PIERCING";
    injuryChips.push(
      makeModifierChip({
        label: apSrcLabel,
        tone: "pos",
        tooltip:
          effectiveDefense &&
          effectiveDefense.flatInjuryPresentation?.activeArmourBeforeAp === 0
            ? `${apSrcLabel}: target has no active non-ignored armour to pierce.`
            : `${apSrcLabel}: reduces target's active Armour modifier by ${action.parsed.armourPiercingCount}.`,
      })
    );
  }

  if (action.appliedAmmo?.addedCritical) {
    injuryChips.push(
      makeModifierChip({
        label: `${action.appliedAmmo.chipLabel} (CRIT)`,
        tone: "pos",
        tooltip: `${action.appliedAmmo.chipLabel} (AMMUNITION): Critical Hit grants +2 INJURY DICE.`,
      })
    );
  }

  for (const fc of flatInjuryChips) {
    injuryChips.push(fc);
  }

  if (action.parsed.hasFire && !effectiveDefense?.negatesFire) {
    injuryChips.push(
      makeModifierChip({
        label: action.appliedAmmo?.addedFire
          ? `${action.appliedAmmo.chipLabel} (FIRE)`
          : "FIRE +1 Blood",
        tone: "warn",
        tooltip: action.appliedAmmo?.addedFire
          ? `${action.appliedAmmo.chipLabel} (AMMUNITION): FIRE inflicts +1 additional BLOOD MARKER on hit.`
          : "FIRE: inflicts +1 additional BLOOD MARKER on hit (unless target negates FIRE).",
      })
    );
  }
  if (action.parsed.hasGas && !effectiveDefense?.negatesGas) {
    injuryChips.push(
      makeModifierChip({
        label: "GAS +1 Blood",
        tone: "warn",
        tooltip:
          "GAS: inflicts +1 additional BLOOD MARKER on hit (unless target negates GAS).",
      })
    );
  }
  if (action.parsed.hasShrapnel && !effectiveDefense?.negatesShrapnel) {
    injuryChips.push(
      makeModifierChip({
        label: "SHRAPNEL +1 Blood",
        tone: "warn",
        tooltip:
          "SHRAPNEL: inflicts +1 additional BLOOD MARKER on hit (unless target negates SHRAPNEL).",
      })
    );
  }

  return {
    hitChips,
    injuryChips,
    flatInjuryChips,
    flatInjurySum,
    netFlatMod,
  };
}

/**
 * Builds the passive `🩸 INJURY` modifier chips for a hit target in Step 2 (`combat_pre_injury`)
 * or a Step 1 compact target summary row (Armour, AP, Duck, Down, DEADLY, Crit, Elemental riders).
 */
export function buildStep2InjuryModifierChips(input: {
  action: UnitCombatActionOption;
  defense: TargetDefenseProfile;
  isCrit?: boolean;
  isDirectOrScatterBase?: boolean;
  isBurningInferno3Sin?: boolean;
}): ModifierChip[] {
  const { action, defense } = input;
  const chips: ModifierChip[] = [];

  if (input.isCrit && defense.critBonusInjuryDice > 0) {
    chips.push(
      makeModifierChip({
        label: `Crit +${defense.critBonusInjuryDice} InjD`,
        tone: "pos",
        tooltip: `Critical Hit: grants +${defense.critBonusInjuryDice} INJURY DICE on this Injury Roll.`,
      })
    );
  }
  if (defense.meltArmourActive) {
    chips.push(
      makeModifierChip({
        label: "Melt Armour (Set 6)",
        tone: "pos",
        tooltip:
          "Melt Armour: sets one Injury die directly to 6 before resolving the Injury Roll.",
      })
    );
  }
  if (defense.infernalStrikeDeadly) {
    chips.push(
      makeModifierChip({
        label: "Infernal Strike (DEADLY 3D6)",
        tone: "pos",
        tooltip:
          "Infernal Strike (DEADLY): direct impact rolls 3D6 and adds all three dice together for the Injury Roll.",
      })
    );
  } else if (defense.muradDirectDeadly) {
    chips.push(
      makeModifierChip({
        label: "Echoing Blast (DEADLY 3D6)",
        tone: "pos",
        tooltip:
          "M.U.R.A.D. Bombard — Echoing Blast (DEADLY): direct hit rolls 3D6 and adds all three dice together for the Injury Roll.",
      })
    );
  } else if (action.parsed.hasDeadly) {
    chips.push(
      makeModifierChip({
        label: "DEADLY 3D6",
        tone: "pos",
        tooltip:
          "DEADLY: roll 3D6 and add all three dice together for the Injury Roll.",
      })
    );
  }
  if (defense.infernalBombDuckApplied) {
    chips.push(
      makeModifierChip({
        label: "Duck (-1 InjD)",
        tone: "neg",
        tooltip:
          'Infernal Bomb — Duck: Target touching >= 0.5" cover terrain between itself and the blast point suffers -1 INJURY DICE',
      })
    );
  }
  for (const im of defense.injuryModifiers) {
    if (im.label === "Manual Injury Dice") continue;
    if (defense.infernalBombDuckApplied && /^duck\b/i.test(im.label)) {
      continue;
    }
    chips.push(
      makeModifierChip({
        label: `${stripRedundantDiceParen(im.label)} ${formatSignedInt(
          im.value
        )} InjD`,
        tone: im.value > 0 ? "pos" : "neg",
        tooltip: resolveInjuryModifierTooltip(im.label, im.value, action),
      })
    );
  }

  const flatChips = buildFlatInjuryModifierChips(defense, {
    skipManualFlat: true,
  }).chips;
  const hasNumericApChip = flatChips.some((c) =>
    /^AP(?:\s+Bullets)?\s+\+\d+/i.test(c.label)
  );
  const showBi3DirectIgnore = Boolean(
    input.isBurningInferno3Sin && input.isDirectOrScatterBase
  );
  if (action.parsed.hasIgnoreArmour || showBi3DirectIgnore) {
    chips.push(
      makeModifierChip({
        label: showBi3DirectIgnore ? "IGNORE ARMOUR (Direct)" : "IGNORE ARMOUR",
        tone: "pos",
        tooltip: showBi3DirectIgnore
          ? "Burning Inferno (3 Sin, Direct Hit): ignores all non-IMPERVIOUS Armour and Shield modifiers on direct hit."
          : "IGNORE ARMOUR: bypasses all non-IMPERVIOUS Armour and Shield modifiers on the Injury Roll.",
      })
    );
  }
  if (action.parsed.armourPiercingCount > 0 && !hasNumericApChip) {
    chips.push(
      makeModifierChip({
        label: "ARMOUR PIERCING",
        tone: "pos",
        tooltip:
          defense.flatInjuryPresentation?.activeArmourBeforeAp === 0
            ? "ARMOUR PIERCING: target has no active non-ignored armour to pierce."
            : `ARMOUR PIERCING: reduces target's active Armour modifier by ${action.parsed.armourPiercingCount}.`,
      })
    );
  }
  for (const fc of flatChips) {
    chips.push(fc);
  }
  if (action.parsed.hasFire && !defense.negatesFire) {
    chips.push(
      makeModifierChip({
        label: "FIRE +1 Blood",
        tone: "warn",
        tooltip:
          "FIRE: inflicts +1 additional BLOOD MARKER on hit (unless target negates FIRE).",
      })
    );
  }
  if (action.parsed.hasGas && !defense.negatesGas) {
    chips.push(
      makeModifierChip({
        label: "GAS +1 Blood",
        tone: "warn",
        tooltip:
          "GAS: inflicts +1 additional BLOOD MARKER on hit (unless target negates GAS).",
      })
    );
  }
  if (action.parsed.hasShrapnel && !defense.negatesShrapnel) {
    chips.push(
      makeModifierChip({
        label: "SHRAPNEL +1 Blood",
        tone: "warn",
        tooltip:
          "SHRAPNEL: inflicts +1 additional BLOOD MARKER on hit (unless target negates SHRAPNEL).",
      })
    );
  }
  return chips;
}

export function renderModifierChipsHtml(chips: readonly ModifierChip[]): string {
  return chips
    .map((c) => {
      const tip = c.tooltip || c.title || "";
      const titleAttr = tip ? ` title="${escapeHtml(tip)}"` : "";
      return `<span class="xcom-mod-pill ${c.tone}"${titleAttr}>${escapeHtml(
        c.label
      )}</span>`;
    })
    .join("");
}

/**
 * Renders up to two compact micro-labeled modifier rows (`🎯 HIT` and `🩸 INJURY`).
 * Only populated rows are rendered so cards and the bottom Combat bar stay vertically tight.
 */
export function renderModifierRowsHtml(
  partitioned: PartitionedCombatModifiers,
  opts?: { variant?: "card" | "bar" }
): string {
  const variant = opts?.variant ?? "card";
  const rows: string[] = [];

  const hasBoth =
    partitioned.hitChips.length > 0 && partitioned.injuryChips.length > 0;
  if (partitioned.hitChips.length > 0) {
    rows.push(
      `<div class="xcom-mod-row is-hit" data-mod-bucket="hit">` +
        `<span class="xcom-mod-row-label is-hit">🎯 HIT</span>` +
        `<div class="xcom-mod-row-chips">${renderModifierChipsHtml(
          partitioned.hitChips
        )}</div>` +
        `</div>`
    );
  }
  if (hasBoth && variant === "bar") {
    rows.push(
      `<span class="xcom-mod-vsep" data-mod-divider="hit-injury" aria-hidden="true"></span>`
    );
  }
  if (partitioned.injuryChips.length > 0) {
    rows.push(
      `<div class="xcom-mod-row is-injury${
        hasBoth && variant === "card" ? " has-hit-divider" : ""
      }" data-mod-bucket="injury"${
        hasBoth && variant === "card" ? ' data-mod-divider="hit-injury"' : ""
      }>` +
        `<span class="xcom-mod-row-label is-injury">🩸 INJURY</span>` +
        `<div class="xcom-mod-row-chips">${renderModifierChipsHtml(
          partitioned.injuryChips
        )}</div>` +
        `</div>`
    );
  }

  if (rows.length === 0) return "";
  return `<div class="xcom-mod-rows${
    variant === "bar" ? " is-bar" : ""
  }">${rows.join("")}</div>`;
}
