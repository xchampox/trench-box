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
  /** Numeric flat Injury modifier delta (defined ONLY for flat Injury contributors). */
  flatDelta?: number;
  /** Optional hover tooltip detailing full equipment/rule source. */
  title?: string;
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
    chips.push({
      label: `${label} ${formatSignedInt(rounded)}`,
      tone: rounded > 0 ? "pos" : "neg",
      flatDelta: rounded,
      ...(title ? { title } : {}),
    });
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
        chips.push({
          label: `AP ${formatSignedInt(rounded)} (Corrosive Ammo)`,
          tone: "pos",
          flatDelta: rounded,
          title: "Corrosive Ammunition (ARMOUR PIERCING)",
        });
      } else if (meta.apSourceLabel) {
        const rounded = Math.round(meta.effectiveApApplied);
        chips.push({
          label: `AP ${formatSignedInt(rounded)} (${meta.apSourceLabel})`,
          tone: "pos",
          flatDelta: rounded,
          title: `${meta.apSourceLabel} (ARMOUR PIERCING)`,
        });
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
    hitChips.push({
      label: `${stripRedundantDiceParen(m.label)} ${formatSignedInt(m.value)}D`,
      tone: m.value > 0 ? "pos" : "neg",
    });
  }
  if (preview.taediumIsOn) {
    hitChips.push({
      label: `⚡ Taedium +${preview.taediumSinGain} Sin (RISKY)`,
      tone: "warn",
    });
  }
  if (
    action.isRangedAttack &&
    legality.isLongRange &&
    !action.isOphidianRifle &&
    (preview.effectiveIgnoreLongRange || action.parsed.hasIgnoreLongRange)
  ) {
    hitChips.push({ label: "Ignore Long Range", tone: "pos" });
  }
  if (action.parsed.blastRadiusInches > 0) {
    hitChips.push({
      label: `BLAST ${action.parsed.blastRadiusInches}"`,
      tone: "warn",
    });
  }
  if (action.parsed.hasScatter) {
    hitChips.push({ label: "SCATTER", tone: "neutral" });
  }

  // ── 🩸 INJURY (Injury Roll Dice + Itemized Flat Modifiers) ────────────────
  if (activeTarget) {
    const mods = activeTarget.clampedModifiers;
    if (mods.spendTargetBlood > 0) {
      injuryChips.push({
        label: `+${mods.spendTargetBlood} Blood`,
        tone: "pos",
      });
    }
    if ((mods.spendTargetInfection ?? 0) > 0) {
      injuryChips.push({
        label: `+${mods.spendTargetInfection} Infect`,
        tone: "pos",
      });
    }
    if (mods.useBloodbath) {
      injuryChips.push({ label: "🩸 Bloodbath", tone: "bloodbath" });
    }
    if (mods.spendTargetBlessings > 0) {
      injuryChips.push({
        label: `-${mods.spendTargetBlessings} Bless`,
        tone: "neg",
      });
    }
    if (mods.manualInjuryDiceMod !== 0) {
      injuryChips.push({
        label: `${formatSignedInt(mods.manualInjuryDiceMod)} InjD`,
        tone: mods.manualInjuryDiceMod > 0 ? "pos" : "neg",
      });
    }
  }

  let flatInjuryChips: ModifierChip[] = [];
  let flatInjurySum = 0;
  let netFlatMod = 0;
  let hasNumericApChip = false;

  if (effectiveDefense) {
    if (effectiveDefense.meltArmourActive) {
      injuryChips.push({ label: "Melt Armour (Set 6)", tone: "pos" });
    }
    if (effectiveDefense.infernalStrikeDeadly) {
      injuryChips.push({
        label: "Infernal Strike (DEADLY 3D6)",
        tone: "pos",
      });
    }
    if (effectiveDefense.muradDirectDeadly) {
      injuryChips.push({
        label: "Echoing Blast (DEADLY 3D6)",
        tone: "pos",
      });
    }
    if (effectiveDefense.infernalBombDuckApplied) {
      injuryChips.push({ label: "Duck (-1 InjD)", tone: "neg" });
    }
    for (const im of effectiveDefense.injuryModifiers) {
      if (activeTarget && im.label === "Manual Injury Dice") continue;
      if (
        effectiveDefense.infernalBombDuckApplied &&
        /^duck\b/i.test(im.label)
      ) {
        continue;
      }
      injuryChips.push({
        label: `${stripRedundantDiceParen(im.label)} ${formatSignedInt(
          im.value
        )} InjD`,
        tone: im.value > 0 ? "pos" : "neg",
      });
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
    injuryChips.push({
      label: showBi3DirectIgnore ? "IGNORE ARMOUR (Direct)" : "IGNORE ARMOUR",
      tone: "pos",
    });
  }
  if (action.parsed.armourPiercingCount > 0 && !hasNumericApChip) {
    const apSrcLabel =
      action.appliedAmmo?.addedArmourPiercing && action.appliedAmmo.chipLabel
        ? action.appliedAmmo.ammoId === "eq_armourpiercingbullets"
          ? "AP Bullets (ARMOUR PIERCING)"
          : `${action.appliedAmmo.chipLabel} (AP)`
        : "ARMOUR PIERCING";
    injuryChips.push({
      label: apSrcLabel,
      tone: "pos",
      title:
        effectiveDefense &&
        effectiveDefense.flatInjuryPresentation?.activeArmourBeforeAp === 0
          ? "Target has no active non-ignored armour to pierce"
          : apSrcLabel,
    });
  }

  if (action.appliedAmmo?.addedCritical) {
    injuryChips.push({
      label: `${action.appliedAmmo.chipLabel} (CRIT)`,
      tone: "pos",
      title: `${action.appliedAmmo.chipLabel}: Critical Hit grants +2 INJURY DICE`,
    });
  }

  for (const fc of flatInjuryChips) {
    injuryChips.push(fc);
  }

  if (action.parsed.hasFire && !effectiveDefense?.negatesFire) {
    injuryChips.push({
      label: action.appliedAmmo?.addedFire
        ? `${action.appliedAmmo.chipLabel} (FIRE)`
        : "FIRE +1 Blood",
      tone: "warn",
      ...(action.appliedAmmo?.addedFire
        ? { title: `${action.appliedAmmo.chipLabel}: FIRE (+1 Blood Marker)` }
        : {}),
    });
  }
  if (action.parsed.hasGas && !effectiveDefense?.negatesGas) {
    injuryChips.push({ label: "GAS +1 Blood", tone: "warn" });
  }
  if (action.parsed.hasShrapnel && !effectiveDefense?.negatesShrapnel) {
    injuryChips.push({ label: "SHRAPNEL +1 Blood", tone: "warn" });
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
    chips.push({
      label: `Crit +${defense.critBonusInjuryDice} InjD`,
      tone: "pos",
    });
  }
  if (defense.meltArmourActive) {
    chips.push({ label: "Melt Armour (Set 6)", tone: "pos" });
  }
  if (defense.infernalStrikeDeadly) {
    chips.push({ label: "Infernal Strike (DEADLY 3D6)", tone: "pos" });
  } else if (defense.muradDirectDeadly) {
    chips.push({ label: "Echoing Blast (DEADLY 3D6)", tone: "pos" });
  } else if (action.parsed.hasDeadly) {
    chips.push({ label: "DEADLY 3D6", tone: "pos" });
  }
  if (defense.infernalBombDuckApplied) {
    chips.push({ label: "Duck (-1 InjD)", tone: "neg" });
  }
  for (const im of defense.injuryModifiers) {
    if (im.label === "Manual Injury Dice") continue;
    if (defense.infernalBombDuckApplied && /^duck\b/i.test(im.label)) {
      continue;
    }
    chips.push({
      label: `${stripRedundantDiceParen(im.label)} ${formatSignedInt(
        im.value
      )} InjD`,
      tone: im.value > 0 ? "pos" : "neg",
    });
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
    chips.push({
      label: showBi3DirectIgnore ? "IGNORE ARMOUR (Direct)" : "IGNORE ARMOUR",
      tone: "pos",
    });
  }
  if (action.parsed.armourPiercingCount > 0 && !hasNumericApChip) {
    chips.push({ label: "ARMOUR PIERCING", tone: "pos" });
  }
  for (const fc of flatChips) {
    chips.push(fc);
  }
  if (action.parsed.hasFire && !defense.negatesFire) {
    chips.push({ label: "FIRE +1 Blood", tone: "warn" });
  }
  if (action.parsed.hasGas && !defense.negatesGas) {
    chips.push({ label: "GAS +1 Blood", tone: "warn" });
  }
  if (action.parsed.hasShrapnel && !defense.negatesShrapnel) {
    chips.push({ label: "SHRAPNEL +1 Blood", tone: "warn" });
  }
  return chips;
}

export function renderModifierChipsHtml(chips: readonly ModifierChip[]): string {
  return chips
    .map((c) => {
      const titleAttr = c.title ? ` title="${escapeHtml(c.title)}"` : "";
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
