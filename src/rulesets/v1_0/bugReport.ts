import { getAwaitingSide } from "../../engine/matchLoop";
import type {
  MatchConfig,
  MatchState,
  PendingMatchReaction,
  RulesetConstants,
  SerializedMatchAction,
  Side,
  TerrainPiece,
} from "../../engine/types";
import { v1_0Ruleset } from "./index";

export const APP_VERSION = "v0.1-alpha";
export const RULES_VERSION = "v1.1";
export const APP_VERSION_BADGE_TEXT = `${APP_VERSION} • Rules ${RULES_VERSION}`;
export const GITHUB_ISSUES_NEW_URL =
  "https://github.com/xchampox/trench-box/issues/new";

export interface BugReportUnitSnapshot {
  id: string;
  code: string;
  name: string;
  side: Side;
  x: number;
  y: number;
  z: number;
  rot: number;
  status: string;
  flags: string[];
  markers: Record<string, number>;
  activated: boolean;
}

export interface BugReportCombatLogEntry {
  turn: number;
  kind: string;
  attacker: string;
  weapon: string;
  target: string;
  outcome?: string;
  targets: Array<{
    code: string;
    outcome: string;
    bloodPlaced: number;
  }>;
}

export interface BugReportBundle {
  schemaVersion: 1;
  appVersion: string;
  rulesVersion: string;
  exportedAt: string;
  note: string;
  seed: number | null;
  board: { width: number; height: number };
  matchConfig: MatchConfig | null;
  rostersSummary: {
    south: { name: string; faction?: string; count: number };
    north: { name: string; faction?: string; count: number };
  };
  phase: string;
  turn: number;
  maxTurns: number;
  vp: { south: number; north: number };
  deedsVp: { south: number; north: number };
  awaitingSide: Side | null;
  pendingReaction: PendingMatchReaction | null;
  rngCursor: number;
  actionLog: SerializedMatchAction[];
  unitsSnapshot: BugReportUnitSnapshot[];
  combatLogTail: BugReportCombatLogEntry[];
  /** Included ONLY in pure unseeded Sandbox (`matchConfig == null`) so deterministic seeded replays stay compact. */
  customTerrain?: TerrainPiece[];
}

function summarizeUnitStatus(flags: readonly string[]): string {
  if (flags.includes("ooa")) return "ooa";
  if (flags.includes("down")) return "down";
  if (flags.includes("shaken")) return "shaken";
  return "standing";
}

function isDeterministicSeededMatch(cfg: MatchConfig | null | undefined): boolean {
  return Boolean(cfg && typeof cfg.seed === "number" && Number.isFinite(cfg.seed));
}

export function buildBugReportBundle(
  state: MatchState,
  note = "",
  ruleset: RulesetConstants = v1_0Ruleset
): BugReportBundle {
  const cfg = state.matchConfig ?? null;
  const seeded = isDeterministicSeededMatch(cfg);
  const awaitingSide = getAwaitingSide(state, ruleset);

  const unitsSnapshot: BugReportUnitSnapshot[] = [];
  for (const side of ["south", "north"] as const) {
    for (const prof of state.rosters[side].profiles) {
      const u = state.units[prof.id];
      if (!u) continue;
      const markers: Record<string, number> = {};
      for (const mk of ["blood", "sin", "blessing", "infection"] as const) {
        const val = u.markers[mk];
        if (typeof val === "number" && val > 0) {
          markers[mk] = val;
        }
      }
      for (const [mk, mv] of Object.entries(u.markers)) {
        if (
          !(mk in markers) &&
          typeof mv === "number" &&
          Number.isFinite(mv) &&
          mv > 0
        ) {
          markers[mk] = mv;
        }
      }
      unitsSnapshot.push({
        id: prof.id,
        code: prof.code,
        name: prof.name,
        side,
        x: u.x,
        y: u.y,
        z: u.z,
        rot: u.rot,
        status: summarizeUnitStatus(u.flags),
        flags: [...u.flags],
        markers,
        activated: u.flags.includes("activated"),
      });
    }
  }

  // `state.combatLog` is stored newest-first; take the 25 most recent entries.
  const rawCombatTail = (state.combatLog ?? []).slice(0, 25);
  const combatLogTail: BugReportCombatLogEntry[] = rawCombatTail.map((entry) => ({
    turn: entry.turn,
    kind: entry.kind,
    attacker: entry.attackerLabel,
    weapon: entry.weaponOrSpellLabel,
    target: entry.targetLabel,
    ...(entry.actionOutcome ? { outcome: entry.actionOutcome } : {}),
    targets: entry.targets.map((t) => ({
      code: t.code,
      outcome: t.outcomeLabel || t.outcome,
      bloodPlaced: t.bloodPlaced,
    })),
  }));

  const bundle: BugReportBundle = {
    schemaVersion: 1,
    appVersion: APP_VERSION,
    rulesVersion: RULES_VERSION,
    exportedAt: new Date().toISOString(),
    note: note.trim(),
    seed: seeded && cfg ? cfg.seed : null,
    board: { width: state.board.width, height: state.board.height },
    matchConfig: cfg ? structuredClone(cfg) : null,
    rostersSummary: {
      south: {
        name: state.rosters.south.name,
        ...(state.rosters.south.faction
          ? { faction: state.rosters.south.faction }
          : {}),
        count: state.rosters.south.profiles.length,
      },
      north: {
        name: state.rosters.north.name,
        ...(state.rosters.north.faction
          ? { faction: state.rosters.north.faction }
          : {}),
        count: state.rosters.north.profiles.length,
      },
    },
    phase: state.scenarioState?.phase ?? "sandbox",
    turn: state.turn,
    maxTurns: state.maxTurns,
    vp: { south: state.vp.south, north: state.vp.north },
    deedsVp: { south: state.deedsVp.south, north: state.deedsVp.north },
    awaitingSide,
    pendingReaction: state.pendingReaction
      ? structuredClone(state.pendingReaction)
      : null,
    rngCursor: state.rngCursor ?? 0,
    actionLog: structuredClone(state.actionLog ?? []),
    unitsSnapshot,
    combatLogTail,
  };

  // Omit bulky terrain polygon vertex arrays whenever deterministic map seed is present.
  if (!seeded && state.terrain.length > 0) {
    bundle.customTerrain = structuredClone(state.terrain);
  }

  return bundle;
}

export function serializeBugReportBundle(bundle: BugReportBundle): string {
  const pretty = JSON.stringify(bundle, null, 2);
  if (pretty.length <= 20_000) {
    return pretty;
  }
  return JSON.stringify(bundle);
}

export function buildBugReportFilename(bundle: BugReportBundle): string {
  const seedOrMode =
    bundle.seed !== null ? `seed${bundle.seed}` : "sandbox";
  const turnNum = Number.isFinite(bundle.turn) ? Math.max(0, Math.trunc(bundle.turn)) : 0;
  return `trench-box-bug-${seedOrMode}-t${turnNum}.json`;
}

export function buildGitHubIssueUrl(bundle: BugReportBundle): string {
  const seedOrMode =
    bundle.seed !== null ? `seed ${bundle.seed}` : "sandbox";
  const cleanNote = bundle.note.replace(/\s+/g, " ").trim().slice(0, 72);
  const titleSuffix = cleanNote ? `: ${cleanNote}` : "";
  const title = `[${bundle.appVersion}] Bug (${seedOrMode}, T${bundle.turn} ${bundle.phase})${titleSuffix}`;
  const bodyLines = [
    `**Build:** ${bundle.appVersion} • Rules ${bundle.rulesVersion} | **Mode/Seed:** ${seedOrMode} | **Turn/Phase:** T${bundle.turn} (${bundle.phase})`,
    `**Summary:** ${cleanNote || "(briefly describe what happened)"}`,
    `**Expected vs Actual:** (what did you expect to happen?)`,
    `**Replay JSON:** Paste (\`Ctrl+V\`) or drag-and-drop \`${buildBugReportFilename(bundle)}\` below.`,
  ];
  const body = bodyLines.join("\n");
  return `${GITHUB_ISSUES_NEW_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}
