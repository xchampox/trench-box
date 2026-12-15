import type { EngineStore } from "../engine/state";
import type {
  BaseShape,
  UnitLoadout,
  UnitProfile,
} from "../engine/types";
import {
  computeUnitWeregildAndStats,
  COURT_SIN_FACTION_IDS,
  PAID_UNIT_ENTRY_UPGRADES,
  PAID_UNIT_UPGRADE_ID_SET,
  resolveAvailableUnitEntryUpgrades,
  resolveBaseArchetypeModelId,
  resolveUnitArmouryChoices,
  resolveUnitEffectiveFactionId,
  resolveUnitGoeticSlotsAndChoices,
  validateUnitLoadout,
} from "../rulesets/v1_0";
import type { ToastTone } from "./rightSidebar";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatCostBadge(
  cost: number | null | undefined,
  currency: "ducats" | "glory" | null | undefined,
  isInnate = false
): string {
  if (isInnate) return "INNATE";
  if (cost === null || cost === undefined) return "—";
  if (cost === 0) return "0 D";
  return currency === "glory" ? `${cost} Glory` : `${cost} Ducats`;
}

export interface LoadoutEditorUIState {
  isOpen: boolean;
  categoryFilter: string;
  searchQuery: string;
  showAllCatalogLoot: boolean;
  showLockedItems: boolean;
}

export function createDefaultLoadoutEditorUIState(): LoadoutEditorUIState {
  return {
    isOpen: true,
    categoryFilter: "all",
    searchQuery: "",
    showAllCatalogLoot: false,
    showLockedItems: true,
  };
}

function ensureClonedLoadout(profile: UnitProfile): UnitLoadout {
  return profile.loadout
    ? structuredClone(profile.loadout)
    : {
        equipment: [],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      };
}

function applyLoadoutMutationToStore(
  store: EngineStore,
  profile: UnitProfile,
  nextLoadout: UnitLoadout,
  opts?: {
    factionId?: string | null;
    sandboxLoadoutOverride?: boolean;
    purchasedUpgrades?: string[];
  }
): void {
  const state = store.getState();
  const ruleset = store.getRuleset();
  const nextFactionId =
    opts?.factionId !== undefined
      ? opts.factionId
      : resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const nextSandbox =
    opts?.sandboxLoadoutOverride !== undefined
      ? opts.sandboxLoadoutOverride
      : Boolean(profile.sandboxLoadoutOverride);

  // Sync Sloth `Witch Knight` ability entry on Hell Knights when switching faction in Loadout Editor
  if (resolveBaseArchetypeModelId(ruleset.catalog, profile) === "md_hellknight") {
    const isSloth = nextFactionId === COURT_SIN_FACTION_IDS.sloth;
    const hasWitch = nextLoadout.abilities.some(
      (a) => a.id.trim().toLowerCase() === "ab_witchknight"
    );
    if (isSloth && !hasWitch && ruleset.catalog.abilities.ab_witchknight) {
      nextLoadout.abilities.push({
        id: "ab_witchknight",
        name: ruleset.catalog.abilities.ab_witchknight.name,
      });
    } else if (!isSloth && hasWitch) {
      nextLoadout.abilities = nextLoadout.abilities.filter(
        (a) => a.id.trim().toLowerCase() !== "ab_witchknight"
      );
    }
  }

  const nextPurchasedUpgrades =
    opts?.purchasedUpgrades !== undefined
      ? [...opts.purchasedUpgrades]
      : profile.purchasedUpgrades
      ? [...profile.purchasedUpgrades]
      : undefined;

  const simulatedProfile: UnitProfile = {
    ...profile,
    ...(nextFactionId ? { factionId: nextFactionId } : {}),
    sandboxLoadoutOverride: nextSandbox,
    loadout: nextLoadout,
    ...(nextPurchasedUpgrades !== undefined
      ? { purchasedUpgrades: nextPurchasedUpgrades }
      : {}),
  };

  const metrics = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId: nextFactionId,
    profile: simulatedProfile,
    recomputeFromCatalog: true,
  });

  nextLoadout.keywords = metrics.keywordRefs;

  // Machine Armour Bulky rule: upgrades <40mm round base to 40mm round
  let nextBase: BaseShape | undefined;
  const hasMachineArmour = nextLoadout.equipment.some(
    (e) => e.id.trim().toLowerCase() === "eq_machinearmour"
  );
  if (
    hasMachineArmour &&
    profile.base.kind === "round" &&
    profile.base.mm < 40
  ) {
    nextBase = { kind: "round", mm: 40 };
  }

  store.updateUnitLoadout(profile.id, {
    ...(opts?.factionId !== undefined ? { factionId: opts.factionId } : {}),
    ...(opts?.sandboxLoadoutOverride !== undefined
      ? { sandboxLoadoutOverride: opts.sandboxLoadoutOverride }
      : {}),
    ...(opts?.purchasedUpgrades !== undefined
      ? { purchasedUpgrades: opts.purchasedUpgrades }
      : {}),
    loadout: nextLoadout,
    stats: {
      rangedDice: metrics.rangedDice,
      meleeDice: metrics.meleeDice,
      armour: metrics.armour,
      costDucats: metrics.costDucats,
      costGlory: metrics.costGlory,
    },
    keywords: metrics.keywords,
    auras: metrics.auras,
    fly: metrics.fly,
    ...(nextBase ? { base: nextBase } : {}),
  });
}

export function mountUnitLoadoutEditor(
  mountEl: HTMLElement,
  store: EngineStore,
  unitId: string,
  uiState: LoadoutEditorUIState,
  onToast?: (msg: string, tone?: ToastTone) => void
): void {
  const render = (): void => {
    const state = store.getState();
    const ruleset = store.getRuleset();
    const { catalog } = ruleset;
    const profile = store.findUnitProfile(unitId);
    if (!profile) {
      mountEl.innerHTML = "";
      return;
    }

    const effectiveFid = resolveUnitEffectiveFactionId(state, catalog, profile);
    const sandboxOverride = Boolean(profile.sandboxLoadoutOverride);

    const metrics = computeUnitWeregildAndStats({
      state,
      ruleset,
      factionId: effectiveFid,
      profile,
    });

    const validation = validateUnitLoadout({
      state,
      catalog,
      factionId: effectiveFid,
      profile,
      sandboxOverride,
    });

    const armouryChoices = resolveUnitArmouryChoices({
      state,
      catalog,
      factionId: effectiveFid,
      profile,
      sandboxOverride,
      includeAllCatalogItems: sandboxOverride && uiState.showAllCatalogLoot,
    });

    const goeticInfo = resolveUnitGoeticSlotsAndChoices({
      state,
      catalog,
      factionId: effectiveFid,
      profile,
      sandboxOverride,
    });

    const unitUpgrades = resolveAvailableUnitEntryUpgrades(
      catalog,
      effectiveFid,
      profile,
      sandboxOverride
    );

    // Build hierarchical faction selector options (Base Faction -> ↳ Variant)
    const allFactions = Object.values(catalog.factions);
    const parentOf = (f: { extends?: string; parentId?: string }) =>
      f.extends ?? f.parentId;
    const baseFactions = allFactions
      .filter((f) => !parentOf(f))
      .sort((a, b) => a.name.localeCompare(b.name));
    const factionOptRows: string[] = [
      `<option value="" ${!effectiveFid ? "selected" : ""}>— All / Generic Sandbox —</option>`,
    ];
    const visitedFids = new Set<string>();
    const appendSubFactions = (parentId: string, depth: number) => {
      const children = allFactions
        .filter((f) => parentOf(f) === parentId && !visitedFids.has(f.id))
        .sort((a, b) => a.name.localeCompare(b.name));
      const indent = "&nbsp;&nbsp;".repeat(depth);
      for (const child of children) {
        visitedFids.add(child.id);
        factionOptRows.push(
          `<option value="${escapeHtml(child.id)}" ${
            child.id === effectiveFid ? "selected" : ""
          }>${indent}↳ ${escapeHtml(child.name)}</option>`
        );
        appendSubFactions(child.id, depth + 1);
      }
    };
    for (const base of baseFactions) {
      visitedFids.add(base.id);
      factionOptRows.push(
        `<option value="${escapeHtml(base.id)}" ${
          base.id === effectiveFid ? "selected" : ""
        }>${escapeHtml(base.name)}</option>`
      );
      appendSubFactions(base.id, 1);
    }
    const factionOptsHtml = factionOptRows.join("");

    // Weregild & Hand Meter badges
    const weregildParts: string[] = [`${metrics.costDucats} Ducats`];
    if (metrics.costGlory > 0) {
      weregildParts.push(`${metrics.costGlory} Glory`);
    }
    const weregildText = weregildParts.join(" + ");

    const handMeterText = validation.isDesecratedSaint
      ? `Arms ${validation.saintArmsUsed}/${validation.saintArmsMax}`
      : `Rng ${validation.rangedHandsUsed}/${validation.rangedHandsMax}H • Mel ${validation.meleeHandsUsed}/${validation.meleeHandsMax}H`;
    const hasViolations = validation.violations.length > 0;

    // Equipped items list
    const equippedOptions = armouryChoices.filter((opt) => opt.equippedCount > 0);
    // Also surface any custom/foreign items already on `profile.loadout.equipment` not in current faction filter
    const shownIds = new Set(equippedOptions.map((o) => o.itemId.toLowerCase()));
    const extraEquippedHtml: string[] = [];
    for (const ref of profile.loadout?.equipment ?? []) {
      const low = ref.id.trim().toLowerCase();
      if (shownIds.has(low)) continue;
      const catEq = catalog.equipment[ref.id] ?? catalog.equipment[low];
      const cnt = Math.max(1, ref.count ?? 1);
      extraEquippedHtml.push(`
        <div class="le-equipped-row">
          <div class="le-eq-info">
            <strong>${escapeHtml(catEq?.name ?? ref.name)}${
        cnt > 1 ? ` ×${cnt}` : ""
      }</strong>
            <span class="le-eq-meta">${escapeHtml(
              (catEq?.keywords ?? []).join(", ") || "Cross-Faction Gear"
            )}</span>
          </div>
          <div class="le-eq-actions">
            <button type="button" class="mini-btn danger-mini" data-le-unequip="${escapeHtml(
              ref.id
            )}" title="Remove 1">✕</button>
          </div>
        </div>
      `);
    }

    const equippedRowsHtml =
      equippedOptions.length === 0 && extraEquippedHtml.length === 0
        ? `<div class="rs-micro-hint">No Battlekit equipped yet.</div>`
        : [
            ...equippedOptions.map((opt) => {
              const costBadge = formatCostBadge(
                opt.cost !== null ? opt.cost * opt.equippedCount : null,
                opt.currency,
                opt.isStarterInnate
              );
              const metaParts: string[] = [];
              if (opt.equipType && opt.equipType !== "Equipment") {
                metaParts.push(opt.equipType);
              }
              if (opt.rangeLabel) metaParts.push(opt.rangeLabel);
              if (opt.keywords.length > 0) {
                metaParts.push(opt.keywords.join(", "));
              }
              const canDuplicate =
                !opt.isStarterInnate &&
                (opt.category === "melee" || opt.category === "ranged") &&
                opt.canEquipNow;
              return `
                <div class="le-equipped-row ${
                  opt.isStarterInnate ? "innate" : ""
                }" title="${escapeHtml(opt.rulesText || opt.name)}">
                  <div class="le-eq-info">
                    <div class="le-eq-title-line">
                      <strong>${escapeHtml(opt.name)}${
                opt.equippedCount > 1 ? ` ×${opt.equippedCount}` : ""
              }</strong>
                      <span class="le-cost-pill ${
                        opt.currency === "glory" ? "glory" : ""
                      }">${escapeHtml(costBadge)}</span>
                    </div>
                    <span class="le-eq-meta">${escapeHtml(
                      metaParts.join(" • ")
                    )}</span>
                  </div>
                  <div class="le-eq-actions">
                    ${
                      canDuplicate
                        ? `<button type="button" class="mini-btn" data-le-equip="${escapeHtml(
                            opt.itemId
                          )}" title="Equip 2nd copy (Dual-Wield)">+1</button>`
                        : ""
                    }
                    ${
                      opt.isStarterInnate
                        ? `<span class="le-innate-tag">LOCKED</span>`
                        : `<button type="button" class="mini-btn danger-mini" data-le-unequip="${escapeHtml(
                            opt.itemId
                          )}" title="Unequip">${
                            opt.equippedCount > 1 ? "−1" : "✕"
                          }</button>`
                    }
                  </div>
                </div>
              `;
            }),
            ...extraEquippedHtml,
          ].join("");

    // Unit-Entry Upgrades (Fix #3: Corpse Candles, Auxilia Sorcerer, Wrath Hellfire Spit)
    const unitUpgradesHtml =
      unitUpgrades.length === 0
        ? ""
        : `
          <div class="le-subblock">
            <div class="field-label">Unit-Entry Upgrades</div>
            <div class="le-upgrades-list">
              ${unitUpgrades
                .map(
                  ({ def, isEquipped }) => `
                    <label class="le-upgrade-row ${
                      isEquipped ? "checked" : ""
                    }" title="${escapeHtml(def.rulesText)}">
                      <input type="checkbox" data-le-unit-upg="${escapeHtml(
                        def.id
                      )}" ${isEquipped ? "checked" : ""} />
                      <div class="le-upg-main">
                        <strong>${escapeHtml(def.name)}</strong>
                        <span class="le-eq-meta">${escapeHtml(
                          def.rulesText
                        )}</span>
                      </div>
                      <span class="le-cost-pill">+${def.cost} ${
                    def.currency === "glory" ? "Glory" : "Ducats"
                  }</span>
                    </label>
                  `
                )
                .join("")}
            </div>
          </div>
        `;

    // Goetic Powers Picker (Fix #4)
    const showGoeticBlock =
      goeticInfo.maxPurchasableSlots > 0 ||
      goeticInfo.options.some((o) => o.isEquipped || o.isInnate);
    const goeticHtml = !showGoeticBlock
      ? ""
      : `
        <div class="le-subblock">
          <div class="le-section-head">
            <span class="field-label no-margin">Goetic Powers &amp; Spells</span>
            <span class="le-slot-badge">Slots ${goeticInfo.usedPurchasableSlots}/${goeticInfo.maxPurchasableSlots}</span>
          </div>
          <div class="le-goetic-list">
            ${goeticInfo.options
              .filter(
                (g) =>
                  g.isInnate ||
                  g.isEquipped ||
                  uiState.showLockedItems ||
                  g.canEquipNow
              )
              .map((g) => {
                const costStr = formatCostBadge(g.cost, g.currency, g.isInnate);
                const sinBadge = g.sinCost ? ` • ${g.sinCost} Sin` : "";
                return `
                  <div class="le-armoury-row ${
                    g.isEquipped ? "equipped" : ""
                  } ${!g.canEquipNow && !g.isEquipped ? "locked" : ""}" title="${escapeHtml(
                  g.rulesText
                )}">
                    <div class="le-eq-info">
                      <div class="le-eq-title-line">
                        <strong>${escapeHtml(g.name)}</strong>
                        <span class="le-cost-pill ${
                          g.currency === "glory" ? "glory" : ""
                        }">${escapeHtml(costStr)}${escapeHtml(sinBadge)}</span>
                      </div>
                      <span class="le-eq-meta">${escapeHtml(
                        g.lockReason && !g.isEquipped && !g.isInnate
                          ? `🔒 ${g.lockReason}`
                          : g.rulesText.slice(0, 110) +
                              (g.rulesText.length > 110 ? "…" : "")
                      )}</span>
                    </div>
                    <div class="le-eq-actions">
                      ${
                        g.isInnate
                          ? `<span class="le-innate-tag">INNATE</span>`
                          : g.isEquipped
                          ? `<button type="button" class="mini-btn danger-mini" data-le-goetic-toggle="${escapeHtml(
                              g.id
                            )}">Remove</button>`
                          : `<button type="button" class="mini-btn primary-mini" data-le-goetic-toggle="${escapeHtml(
                              g.id
                            )}" ${!g.canEquipNow ? "disabled" : ""}>+ Take</button>`
                      }
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `;

    // Filter Armoury options by category + search query
    const q = uiState.searchQuery.trim().toLowerCase();
    const catFilter = uiState.categoryFilter;
    const filteredArmoury = armouryChoices.filter((opt) => {
      if (opt.isStarterInnate) return false;
      if (!uiState.showLockedItems && !opt.canEquipNow && opt.equippedCount === 0) {
        return false;
      }
      if (catFilter !== "all") {
        if (catFilter === "defense") {
          if (opt.category !== "armour" && opt.category !== "shield") {
            return false;
          }
        } else if (catFilter === "gear") {
          if (opt.category !== "equipment" && opt.category !== "glory") {
            return false;
          }
        } else if (opt.category !== catFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${opt.name} ${opt.keywords.join(" ")} ${opt.stipulations.join(
          " "
        )}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const armouryRowsHtml =
      filteredArmoury.length === 0
        ? `<div class="rs-micro-hint">No matching Armoury items.</div>`
        : filteredArmoury
            .map((opt) => {
              const costStr = formatCostBadge(opt.cost, opt.currency);
              const tags: string[] = [];
              if (opt.equipType && opt.equipType !== "Equipment") {
                tags.push(opt.equipType);
              }
              if (opt.rangeLabel) tags.push(opt.rangeLabel);
              if (opt.keywords.length > 0) tags.push(opt.keywords.join(", "));
              const subLine =
                !opt.canEquipNow && opt.equipLockReason
                  ? `🔒 ${opt.equipLockReason}`
                  : tags.join(" • ") || "Equipment";

              return `
                <div class="le-armoury-row ${
                  opt.equippedCount > 0 ? "equipped" : ""
                } ${!opt.canEquipNow ? "locked" : ""}" title="${escapeHtml(
                [tags.join(" • "), opt.rulesText].filter(Boolean).join("\n")
              )}">
                  <div class="le-eq-info">
                    <div class="le-eq-title-line">
                      <strong>${escapeHtml(opt.name)}${
                opt.equippedCount > 0 ? ` (×${opt.equippedCount})` : ""
              }</strong>
                      <span class="le-cost-pill ${
                        opt.currency === "glory" ? "glory" : ""
                      }">${escapeHtml(costStr)}</span>
                    </div>
                    <span class="le-eq-meta">${escapeHtml(subLine)}</span>
                  </div>
                  <div class="le-eq-actions">
                    <button
                      type="button"
                      class="mini-btn primary-mini"
                      data-le-equip="${escapeHtml(opt.itemId)}"
                      ${!opt.canEquipNow ? "disabled" : ""}
                    >
                      + Equip
                    </button>
                  </div>
                </div>
              `;
            })
            .join("");

    const violationBannerHtml = hasViolations
      ? `
        <div class="le-violation-banner">
          <strong>${sandboxOverride ? "⚠ Sandbox Override Active:" : "⛔ Slot / Rule Violation:"}</strong>
          <div>${validation.violations.map((v) => escapeHtml(v)).join(" • ")}</div>
        </div>
      `
      : "";

    const cats: Array<{ id: string; label: string }> = [
      { id: "all", label: "All" },
      { id: "ranged", label: "Ranged" },
      { id: "melee", label: "Melee" },
      { id: "grenade", label: "Grenade" },
      { id: "defense", label: "Armour/Shld" },
      { id: "gear", label: "Gear" },
    ];

    mountEl.innerHTML = `
      <details class="collapsible-sub loadout-editor-details" ${
        uiState.isOpen ? "open" : ""
      }>
        <summary class="le-summary">
          <span>⚔ Loadout &amp; Armoury</span>
          <span class="le-weregild-badge" title="Total Recruitment + Battlekit + Goetic Weregild">${escapeHtml(
            weregildText
          )}</span>
        </summary>
        <div class="sub-body le-body">
          <div class="le-status-bar">
            <span class="le-hands-pill ${hasViolations ? "warn" : ""}">${escapeHtml(
      handMeterText
    )}</span>
            <label class="le-override-toggle" title="Relax faction, hand, and slot restrictions for sandbox testing or cross-faction loot">
              <input type="checkbox" id="le-sandbox-override" ${
                sandboxOverride ? "checked" : ""
              } />
              <span>Sandbox Override</span>
            </label>
          </div>

          ${violationBannerHtml}

          <div class="le-faction-row">
            <select id="le-faction-select" class="field-input compact-select" title="Faction Armoury Context">
              ${factionOptsHtml}
            </select>
            ${
              sandboxOverride
                ? `
                  <label class="le-override-toggle" title="Include all 264 Battlekit items across every faction">
                    <input type="checkbox" id="le-all-loot" ${
                      uiState.showAllCatalogLoot ? "checked" : ""
                    } />
                    <span>All Loot</span>
                  </label>
                `
                : ""
            }
          </div>

          <div class="le-subblock">
            <div class="field-label">Equipped Battlekit</div>
            <div class="le-equipped-list">${equippedRowsHtml}</div>
          </div>

          ${unitUpgradesHtml}
          ${goeticHtml}

          <div class="le-subblock">
            <div class="le-section-head">
              <span class="field-label no-margin">Faction Armoury (${
                filteredArmoury.length
              })</span>
              <label class="le-override-toggle">
                <input type="checkbox" id="le-show-locked" ${
                  uiState.showLockedItems ? "checked" : ""
                } />
                <span>Show Locked</span>
              </label>
            </div>
            <div class="chip-wrap le-cat-pills">
              ${cats
                .map(
                  (c) =>
                    `<button type="button" class="mini-chip ${
                      uiState.categoryFilter === c.id ? "active" : ""
                    }" data-le-cat="${c.id}">${c.label}</button>`
                )
                .join("")}
            </div>
            <input
              type="search"
              id="le-search-input"
              class="field-input compact-input"
              placeholder="Search weapons, armour, keywords..."
              value="${escapeHtml(uiState.searchQuery)}"
            />
            <div class="le-armoury-list loadout-armoury-list">${armouryRowsHtml}</div>
          </div>
        </div>
      </details>
    `;

    // Bind events
    const detailsEl = mountEl.querySelector<HTMLDetailsElement>(
      ".loadout-editor-details"
    );
    detailsEl?.addEventListener("toggle", () => {
      uiState.isOpen = Boolean(detailsEl.open);
    });

    mountEl
      .querySelector<HTMLInputElement>("#le-sandbox-override")
      ?.addEventListener("change", (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        const curProf = store.findUnitProfile(unitId);
        if (!curProf) return;
        applyLoadoutMutationToStore(
          store,
          curProf,
          ensureClonedLoadout(curProf),
          { sandboxLoadoutOverride: checked }
        );
      });

    mountEl
      .querySelector<HTMLSelectElement>("#le-faction-select")
      ?.addEventListener("change", (e) => {
        const val = (e.target as HTMLSelectElement).value || null;
        const curProf = store.findUnitProfile(unitId);
        if (!curProf) return;
        applyLoadoutMutationToStore(
          store,
          curProf,
          ensureClonedLoadout(curProf),
          { factionId: val }
        );
      });

    mountEl
      .querySelector<HTMLInputElement>("#le-all-loot")
      ?.addEventListener("change", (e) => {
        uiState.showAllCatalogLoot = (e.target as HTMLInputElement).checked;
        render();
      });

    mountEl
      .querySelector<HTMLInputElement>("#le-show-locked")
      ?.addEventListener("change", (e) => {
        uiState.showLockedItems = (e.target as HTMLInputElement).checked;
        render();
      });

    mountEl
      .querySelectorAll<HTMLButtonElement>("[data-le-cat]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          uiState.categoryFilter = btn.dataset.leCat ?? "all";
          render();
        });
      });

    const searchInput =
      mountEl.querySelector<HTMLInputElement>("#le-search-input");
    searchInput?.addEventListener("input", () => {
      const pos = searchInput.selectionStart ?? searchInput.value.length;
      uiState.searchQuery = searchInput.value;
      render();
      const nextSearch =
        mountEl.querySelector<HTMLInputElement>("#le-search-input");
      if (nextSearch) {
        nextSearch.focus();
        nextSearch.setSelectionRange(pos, pos);
      }
    });

    // Equip Battlekit item
    mountEl
      .querySelectorAll<HTMLButtonElement>("[data-le-equip]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const itemId = btn.dataset.leEquip;
          const curProf = store.findUnitProfile(unitId);
          if (!itemId || !curProf) return;
          const catEq =
            catalog.equipment[itemId] ?? catalog.equipment[itemId.toLowerCase()];
          if (!catEq) return;

          const nextLoadout = ensureClonedLoadout(curProf);
          const existing = nextLoadout.equipment.find(
            (r) => r.id.trim().toLowerCase() === catEq.id.toLowerCase()
          );
          if (existing) {
            existing.count = Math.max(1, existing.count ?? 1) + 1;
          } else {
            nextLoadout.equipment.push({
              id: catEq.id,
              name: catEq.name,
              count: 1,
            });
          }

          applyLoadoutMutationToStore(store, curProf, nextLoadout);
          onToast?.(`Equipped ${catEq.name} on [${curProf.code}].`, "info");
        });
      });

    // Unequip Battlekit item
    mountEl
      .querySelectorAll<HTMLButtonElement>("[data-le-unequip]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const itemId = (btn.dataset.leUnequip ?? "").trim().toLowerCase();
          const curProf = store.findUnitProfile(unitId);
          if (!itemId || !curProf) return;

          const nextLoadout = ensureClonedLoadout(curProf);
          const idx = nextLoadout.equipment.findIndex(
            (r) => r.id.trim().toLowerCase() === itemId
          );
          if (idx >= 0) {
            const curCnt = Math.max(1, nextLoadout.equipment[idx].count ?? 1);
            const removedName = nextLoadout.equipment[idx].name;
            if (curCnt > 1) {
              nextLoadout.equipment[idx].count = curCnt - 1;
            } else {
              nextLoadout.equipment.splice(idx, 1);
            }
            applyLoadoutMutationToStore(store, curProf, nextLoadout);
            onToast?.(`Removed ${removedName} from [${curProf.code}].`, "info");
          }
        });
      });

    // Unit-Entry Upgrade checkbox toggle
    mountEl
      .querySelectorAll<HTMLInputElement>("[data-le-unit-upg]")
      .forEach((chk) => {
        chk.addEventListener("change", () => {
          const upgId = (chk.dataset.leUnitUpg ?? "").trim().toLowerCase();
          const def = PAID_UNIT_ENTRY_UPGRADES.find((u) => u.id === upgId);
          const curProf = store.findUnitProfile(unitId);
          if (!def || !curProf) return;

          const nextLoadout = ensureClonedLoadout(curProf);
          nextLoadout.upgrades = nextLoadout.upgrades.filter(
            (u) => u.id.trim().toLowerCase() !== upgId
          );
          nextLoadout.abilities = nextLoadout.abilities.filter(
            (a) => a.id.trim().toLowerCase() !== upgId
          );

          const nextPurchased = new Set<string>(
            (curProf.purchasedUpgrades ?? []).map((id) => id.trim().toLowerCase())
          );
          for (const up of nextLoadout.upgrades) {
            const low = up.id.trim().toLowerCase();
            if (PAID_UNIT_UPGRADE_ID_SET.has(low)) {
              nextPurchased.add(low);
            }
          }

          if (chk.checked) {
            nextPurchased.add(def.id);
            nextLoadout.upgrades.push({ id: def.id, name: def.name });
          } else {
            nextPurchased.delete(def.id);
          }

          applyLoadoutMutationToStore(store, curProf, nextLoadout, {
            purchasedUpgrades: [...nextPurchased],
          });
          onToast?.(
            `${chk.checked ? "Added" : "Removed"} ${def.name} (${
              chk.checked ? `+${def.cost}` : `-${def.cost}`
            } Ducats) on [${curProf.code}].`,
            "info"
          );
        });
      });

    // Goetic Power toggle
    mountEl
      .querySelectorAll<HTMLButtonElement>("[data-le-goetic-toggle]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const gId = (btn.dataset.leGoeticToggle ?? "").trim();
          const low = gId.toLowerCase();
          const curProf = store.findUnitProfile(unitId);
          const entry = catalog.upgrades[gId] ?? catalog.upgrades[low];
          if (!curProf || !entry || PAID_UNIT_UPGRADE_ID_SET.has(low)) return;

          const nextLoadout = ensureClonedLoadout(curProf);
          const existingIdx = nextLoadout.upgrades.findIndex(
            (u) => u.id.trim().toLowerCase() === low
          );
          if (existingIdx >= 0) {
            nextLoadout.upgrades.splice(existingIdx, 1);
            applyLoadoutMutationToStore(store, curProf, nextLoadout);
            onToast?.(`Removed ${entry.name} from [${curProf.code}].`, "info");
          } else {
            nextLoadout.upgrades.push({ id: entry.id, name: entry.name });
            applyLoadoutMutationToStore(store, curProf, nextLoadout);
            onToast?.(`Learned ${entry.name} on [${curProf.code}].`, "info");
          }
        });
      });
  };

  render();
}
