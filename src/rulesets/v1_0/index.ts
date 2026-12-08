import type { BaseShape, RulesetConstants } from "../../engine/types";
import rawConstants from "./constants.json";

function parseBaseShape(raw: {
  kind: string;
  mm?: number;
  widthMm?: number;
  lengthMm?: number;
}): BaseShape {
  if (raw.kind === "round" && typeof raw.mm === "number") {
    return { kind: "round", mm: raw.mm };
  }
  if (
    raw.kind === "oval" &&
    typeof raw.widthMm === "number" &&
    typeof raw.lengthMm === "number"
  ) {
    return { kind: "oval", widthMm: raw.widthMm, lengthMm: raw.lengthMm };
  }
  throw new Error(`Invalid base shape in ruleset constants: ${JSON.stringify(raw)}`);
}

export const v1_0Ruleset: RulesetConstants = {
  id: rawConstants.id,
  label: rawConstants.label,
  boardSizes: rawConstants.boardSizes.map((b) => ({
    id: b.id,
    label: b.label,
    width: b.width,
    height: b.height,
    isDefault: Boolean(b.isDefault),
  })),
  baseCatalog: rawConstants.baseCatalog.map((entry) => ({
    id: entry.id,
    label: entry.label,
    base: parseBaseShape(entry.base),
    silhouetteHeight: entry.silhouetteHeight,
  })),
  markerTypes: rawConstants.markerTypes.map((m) => ({
    id: m.id,
    label: m.label,
    color: m.color,
    max: m.max,
  })),
  statusFlags: rawConstants.statusFlags.map((f) => ({
    id: f.id,
    label: f.label,
    halvesHeight: Boolean(f.halvesHeight),
  })),
  terrainPresets: rawConstants.terrainPresets.map((t) => ({
    id: t.id,
    label: t.label,
    floorZ: t.floorZ,
    blockingZ: t.blockingZ,
    tags: [...t.tags],
  })),
  dice: {
    successTarget: rawConstants.dice.successTarget,
    critTarget: rawConstants.dice.critTarget,
    armourCap: rawConstants.dice.armourCap,
    injuryBrackets: {
      noEffectMax: rawConstants.dice.injuryBrackets.noEffectMax,
      minorMax: rawConstants.dice.injuryBrackets.minorMax,
      downMax: rawConstants.dice.injuryBrackets.downMax,
    },
  },
};

const RULESET_REGISTRY: Record<string, RulesetConstants> = {
  [v1_0Ruleset.id]: v1_0Ruleset,
};

export function getRuleset(id?: string): RulesetConstants {
  if (id && RULESET_REGISTRY[id]) {
    return RULESET_REGISTRY[id];
  }
  return v1_0Ruleset;
}
