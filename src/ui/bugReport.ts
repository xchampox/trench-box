import type {
  MatchConfig,
  MatchState,
  PendingMatchReaction,
  RulesetConstants,
  SerializedMatchAction,
  Side,
  TerrainPiece,
} from "../engine/types";
import {
  APP_VERSION,
  APP_VERSION_BADGE_TEXT,
  buildBugReportBundle,
  GITHUB_ISSUES_NEW_URL,
  RULES_VERSION,
  serializeBugReportBundle,
  v1_0Ruleset,
  type BugReportBundle,
  type BugReportCombatLogEntry,
  type BugReportUnitSnapshot,
} from "../rulesets/v1_0";

export const GITHUB_ISSUE_URL_MAX_LENGTH = 6500;
export const GITHUB_ISSUE_BODY_MAX_CHARS = 62_000;
export const DEFAULT_BUG_RELAY_URL =
  "https://trench-box-bug-relay.xchampox.workers.dev/report-bug";

const MAX_LEGACY_TITLE_LENGTH = 72;
const MAX_FORMATTED_TITLE_LENGTH = 180;
const SENSITIVE_QUERY_PARAM_RE =
  /(?:^|_|-)(?:token|pat|key|apikey|secret|auth|password|passwd|code|session|jwt|bearer)(?:$|_|-)/i;

export interface BugReportEnvironmentContext {
  appVersion: string;
  rulesVersion: string;
  timestamp: string;
  pagePath: string;
  viewport: string;
  viewportWidth: number | null;
  viewportHeight: number | null;
  devicePixelRatio: number | null;
  browserOs: string;
}

export interface BugReportActiveActivationSummary {
  unitId: string;
  unitCode: string | null;
  unitName: string | null;
  movementSlot: string | null;
  moveUsed: boolean;
  moveUsedInches: number;
  dashUsed: boolean;
  dashAttempted: boolean;
  dashPassed: boolean;
  shootUsed: boolean;
  fightUsed: boolean;
  declaredChargeTargetId: string | null;
  chargeSucceeded: boolean | null;
}

export interface BugReportPendingReactionSummary {
  id: string;
  kind: string;
  step: string | null;
  awaitingSide: Side;
  actorUnitId: string;
  targetUnitId: string | null;
}

export interface BugReportMoraleSideSummary {
  startingCount: number;
  checked: boolean;
  passed: boolean;
  status: string;
}

export interface BugReportClaimedDeedSummary {
  deedId: string;
  deedName: string;
  side: Side;
  turn: number;
  vp: number;
}

export interface BugReportUnitRow extends BugReportUnitSnapshot {
  deployed: boolean;
  queuedReinforcement: boolean;
  down: boolean;
  outOfAction: boolean;
  toughSpent: boolean;
  scenarioCounter?: { label: string; count: number };
}

export interface BugReportPayload extends BugReportBundle {
  schemaVersion: 1;
  title: string;
  notes: string;
  reporter?: string;
  environment: BugReportEnvironmentContext;
  activeSide: Side | null;
  activeUnit: { id: string; code: string; name: string; side: Side } | null;
  activeActivation: BugReportActiveActivationSummary | null;
  pendingReactionSummary: BugReportPendingReactionSummary | null;
  morale: {
    south: BugReportMoraleSideSummary;
    north: BugReportMoraleSideSummary;
  };
  claimedDeeds: BugReportClaimedDeedSummary[];
  unitsSnapshot: BugReportUnitRow[];
  /** Full terrain list when present (omitted in Tier 2 of GitHub Issue embedding when seeded). */
  terrain?: TerrainPiece[];
  /** Optional compaction metadata added only to the embedded JSON copy on Tiers 1–3. */
  compactionNotice?: string;
  terrainOmittedCount?: number;
}

export interface BuildBugReportPayloadOptions {
  ruleset?: RulesetConstants;
  title?: string;
  notes?: string;
  reporter?: string;
  env?: Partial<BugReportEnvironmentContext>;
}

export interface FormattedGitHubBugIssue {
  title: string;
  body: string;
  truncatedTier: 0 | 1 | 2 | 3;
}

export interface SubmitBugReportOptions {
  endpointUrl?: string;
  timeoutMs?: number;
  website?: string;
  fetchImpl?: typeof fetch;
}

export type SubmitBugReportResult =
  | { ok: true; issueNumber: number; issueUrl: string }
  | { ok: false; error: string; retryAfterSec?: number };

export interface GitHubBugIssuePayloadOptions {
  bundle: BugReportBundle;
  note?: string;
  serializedJson?: string;
  maxUrlLength?: number;
}

export interface GitHubBugIssuePayload {
  title: string;
  headerMarkdown: string;
  detailsMarkdown: string;
  fullMarkdown: string;
  issueUrl: string;
  clipboardText: string;
  embeddedInUrl: boolean;
}

function clampText(raw: string, maxLen: number): string {
  if (raw.length <= maxLen) return raw;
  return `${raw.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Neutralizes bare `@username` GitHub mentions by inserting a zero-width space
 * right after `@` so user-submitted bug reports cannot ping arbitrary accounts.
 * Preserves email addresses (`word@domain`).
 */
export function neutralizeGitHubMentions(raw: string): string {
  return raw.replace(
    /(^|[^\w/@])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g,
    "$1@\u200B$2"
  );
}

/**
 * Prevents triple-backtick sequences in user text from breaking out of Markdown
 * fenced blocks.
 */
export function guardMarkdownCodeFence(raw: string): string {
  return raw.replace(/`{3,}/g, (match) =>
    match.split("").join("\u200B")
  );
}

function escapeJsonFenceBreakouts(rawJson: string): string {
  return rawJson.replace(/```/g, "\\u0060\\u0060\\u0060");
}

function sanitizePagePath(rawUrlOrPath?: string): string {
  let pathname = "/";
  let search = "";

  if (typeof rawUrlOrPath === "string" && rawUrlOrPath.trim()) {
    try {
      const parsed = new URL(rawUrlOrPath, "https://trench-box.local");
      pathname = parsed.pathname || "/";
      search = parsed.search || "";
    } catch {
      const withoutHash = rawUrlOrPath.split("#")[0] ?? "/";
      const qIdx = withoutHash.indexOf("?");
      pathname = qIdx >= 0 ? withoutHash.slice(0, qIdx) || "/" : withoutHash;
      search = qIdx >= 0 ? withoutHash.slice(qIdx) : "";
    }
  } else if (typeof window !== "undefined" && window.location) {
    pathname = window.location.pathname || "/";
    search = window.location.search || "";
  }

  if (!search) return pathname;

  try {
    const params = new URLSearchParams(search);
    const kept = new URLSearchParams();
    for (const [key, val] of params.entries()) {
      if (SENSITIVE_QUERY_PARAM_RE.test(key)) continue;
      kept.append(key, val);
    }
    const qs = kept.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  } catch {
    return pathname;
  }
}

function detectConciseBrowserOs(userAgent?: string): string {
  const ua =
    userAgent ??
    (typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
      ? navigator.userAgent
      : "");
  if (!ua) {
    const nodeProc = (
      globalThis as {
        process?: { versions?: { node?: string }; platform?: string };
      }
    ).process;
    if (nodeProc?.versions?.node) {
      return `Node ${nodeProc.versions.node} / ${nodeProc.platform ?? "unknown"}`;
    }
    return "Unknown";
  }

  let browser = "Browser";
  const edge = /Edg\/([\d.]+)/.exec(ua);
  const firefox = /Firefox\/([\d.]+)/.exec(ua);
  const chrome = /Chrome\/([\d.]+)/.exec(ua);
  const safari = /Version\/([\d.]+).*Safari\//.exec(ua);
  if (edge) browser = `Edge ${edge[1]!.split(".")[0]}`;
  else if (firefox) browser = `Firefox ${firefox[1]!.split(".")[0]}`;
  else if (chrome) browser = `Chrome ${chrome[1]!.split(".")[0]}`;
  else if (safari) browser = `Safari ${safari[1]!.split(".")[0]}`;

  let os = "Unknown OS";
  if (/Windows NT/i.test(ua)) os = "Windows";
  else if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Mac OS X/i.test(ua)) os = "macOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  return `${browser} / ${os}`;
}

function captureEnvironmentContext(
  timestamp: string,
  override?: Partial<BugReportEnvironmentContext>
): BugReportEnvironmentContext {
  const winW =
    override?.viewportWidth !== undefined
      ? override.viewportWidth
      : typeof window !== "undefined" && Number.isFinite(window.innerWidth)
      ? Math.round(window.innerWidth)
      : null;
  const winH =
    override?.viewportHeight !== undefined
      ? override.viewportHeight
      : typeof window !== "undefined" && Number.isFinite(window.innerHeight)
      ? Math.round(window.innerHeight)
      : null;
  const dpr =
    override?.devicePixelRatio !== undefined
      ? override.devicePixelRatio
      : typeof window !== "undefined" &&
        typeof window.devicePixelRatio === "number" &&
        Number.isFinite(window.devicePixelRatio)
      ? Number(window.devicePixelRatio.toFixed(2))
      : null;

  const viewport =
    override?.viewport ??
    (winW !== null && winH !== null
      ? `${winW}x${winH}${dpr !== null ? ` @${dpr}x` : ""}`
      : "headless");

  return {
    appVersion: override?.appVersion ?? APP_VERSION,
    rulesVersion: override?.rulesVersion ?? RULES_VERSION,
    timestamp: override?.timestamp ?? timestamp,
    pagePath: sanitizePagePath(override?.pagePath),
    viewport,
    viewportWidth: winW,
    viewportHeight: winH,
    devicePixelRatio: dpr,
    browserOs: override?.browserOs ?? detectConciseBrowserOs(),
  };
}

function deriveSummaryTitle(
  explicitTitle: string,
  notes: string,
  seed: number | null,
  turn: number,
  phase: string
): string {
  const cleanedExplicit = explicitTitle.replace(/\s+/g, " ").trim();
  if (cleanedExplicit) {
    return clampText(cleanedExplicit, 140);
  }
  const firstLine = notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine) {
    const sentenceMatch = /^(.+?[.!?])(?:\s|$)/.exec(firstLine);
    const derived = (sentenceMatch ? sentenceMatch[1]! : firstLine)
      .replace(/\s+/g, " ")
      .trim();
    if (derived) {
      return clampText(derived, 140);
    }
  }
  const seedLabel = seed !== null ? `Seed ${seed}` : "Sandbox";
  return `Bug Report (${seedLabel}, T${turn} ${phase})`;
}

function formatControllerLabel(ctrl: string | undefined): string {
  return ctrl === "ai" ? "Sparring Bot" : "Human";
}

function summarizePendingReaction(
  reaction: PendingMatchReaction | null | undefined
): BugReportPendingReactionSummary | null {
  if (!reaction) return null;
  const payload = reaction.payload ?? {};
  const stepCandidate =
    typeof payload.step === "string"
      ? payload.step
      : typeof payload.stage === "string"
      ? payload.stage
      : typeof payload.activeHookKind === "string"
      ? payload.activeHookKind
      : null;
  return {
    id: reaction.id,
    kind: reaction.kind,
    step: stepCandidate,
    awaitingSide: reaction.awaitingSide,
    actorUnitId: reaction.actorUnitId,
    targetUnitId: reaction.targetUnitId ?? null,
  };
}

export function buildBugReportPayload(
  state: MatchState,
  options: BuildBugReportPayloadOptions = {}
): BugReportPayload {
  const ruleset = options.ruleset ?? v1_0Ruleset;
  const rawNotes = (options.notes ?? "").trim();
  const rawTitle = (options.title ?? "").trim();
  const rawReporter = (options.reporter ?? "").trim();

  const baseBundle = buildBugReportBundle(state, rawNotes, ruleset);
  const env = captureEnvironmentContext(baseBundle.exportedAt, options.env);
  const derivedTitle = deriveSummaryTitle(
    rawTitle,
    rawNotes,
    baseBundle.seed,
    baseBundle.turn,
    baseBundle.phase
  );

  // Build unit profile lookup for active unit & deployed/queued unit table
  const profileById = new Map<
    string,
    { id: string; code: string; name: string; side: Side }
  >();
  for (const side of ["south", "north"] as const) {
    for (const prof of state.rosters[side].profiles) {
      profileById.set(prof.id, {
        id: prof.id,
        code: prof.code,
        name: prof.name,
        side,
      });
    }
  }

  const queuedBySide = {
    south: new Set(state.scenarioState?.reinforcementQueueBySide?.south ?? []),
    north: new Set(state.scenarioState?.reinforcementQueueBySide?.north ?? []),
  };
  const scenarioCounters = state.scenarioState?.unitScenarioCounters ?? {};

  const unitsSnapshot: BugReportUnitRow[] = [];
  for (const side of ["south", "north"] as const) {
    for (const prof of state.rosters[side].profiles) {
      const u = state.units[prof.id];
      const isQueued = queuedBySide[side].has(prof.id);
      if (!u && !isQueued) continue;

      const flags = u ? [...u.flags] : [];
      const markers: Record<string, number> = {};
      if (u) {
        for (const [mk, mv] of Object.entries(u.markers)) {
          if (typeof mv === "number" && Number.isFinite(mv) && mv > 0) {
            markers[mk] = mv;
          }
        }
      }
      const counter = scenarioCounters[prof.id];
      const down = flags.includes("down");
      const outOfAction = flags.includes("ooa");
      const activated = flags.includes("activated");
      const toughSpent = flags.includes("tough_spent");
      const status = !u
        ? "queued"
        : outOfAction
        ? "ooa"
        : down
        ? "down"
        : flags.includes("shaken")
        ? "shaken"
        : "standing";

      unitsSnapshot.push({
        id: prof.id,
        code: prof.code,
        name: prof.name,
        side,
        deployed: Boolean(u),
        queuedReinforcement: isQueued,
        x: u ? u.x : 0,
        y: u ? u.y : 0,
        z: u ? u.z : 0,
        rot: u ? u.rot : 0,
        status,
        flags,
        down,
        outOfAction,
        activated,
        toughSpent,
        markers,
        ...(counter
          ? { scenarioCounter: { label: counter.label, count: counter.count } }
          : {}),
      });
    }
  }

  const act = state.activeActivation ?? null;
  const activeUnitInfo = act?.unitId ? profileById.get(act.unitId) ?? null : null;
  const activeActivation: BugReportActiveActivationSummary | null = act
    ? {
        unitId: act.unitId,
        unitCode: activeUnitInfo?.code ?? null,
        unitName: activeUnitInfo?.name ?? null,
        movementSlot: act.movementSlot ?? null,
        moveUsed: act.moveUsedInches > 0 || act.movementSlot !== null,
        moveUsedInches: Number(act.moveUsedInches.toFixed(2)),
        dashUsed: act.dashAttempted || act.dashUsedInches > 0,
        dashAttempted: act.dashAttempted,
        dashPassed: act.dashPassed,
        shootUsed: act.shootUsed,
        fightUsed: act.fightUsed,
        declaredChargeTargetId: act.declaredChargeTargetId ?? null,
        chargeSucceeded:
          act.chargeSucceeded === undefined ? null : act.chargeSucceeded,
      }
    : null;

  const moralePhase = state.scenarioState?.moralePhase ?? null;
  const startingCounts = state.scenarioState?.startingMoraleCount ?? {
    south: state.rosters.south.profiles.length,
    north: state.rosters.north.profiles.length,
  };
  const formatMoraleStatus = (side: Side): string => {
    const ss = state.sideState?.[side];
    if (ss?.fled) return "fled";
    if (ss?.shaken) return "shaken";
    return "steady";
  };
  const morale = {
    south: {
      startingCount: startingCounts.south,
      checked: Boolean(moralePhase?.checkedSides.south),
      passed: Boolean(moralePhase?.passedSides.south),
      status: formatMoraleStatus("south"),
    },
    north: {
      startingCount: startingCounts.north,
      checked: Boolean(moralePhase?.checkedSides.north),
      passed: Boolean(moralePhase?.passedSides.north),
      status: formatMoraleStatus("north"),
    },
  };

  const claimedDeeds: BugReportClaimedDeedSummary[] = Object.values(
    state.scenarioState?.claimedDeeds ?? {}
  ).map((d) => ({
    deedId: d.deedId,
    deedName: d.deedName,
    side: d.side,
    turn: d.turn,
    vp: d.vp ?? 1,
  }));

  const fullCombatLogTail: BugReportCombatLogEntry[] = (
    state.combatLog ?? []
  ).map((entry) => ({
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

  const payload: BugReportPayload = {
    ...baseBundle,
    schemaVersion: 1,
    title: derivedTitle,
    notes: rawNotes,
    note: rawNotes,
    ...(rawReporter ? { reporter: rawReporter } : {}),
    environment: env,
    activeSide: state.activeSide ?? null,
    activeUnit: activeUnitInfo,
    activeActivation,
    pendingReactionSummary: summarizePendingReaction(state.pendingReaction),
    morale,
    claimedDeeds,
    unitsSnapshot,
    combatLogTail: fullCombatLogTail,
  };

  if (state.terrain.length > 0) {
    payload.terrain = structuredClone(state.terrain);
  }

  return payload;
}

function escapeTableCell(raw: string): string {
  return guardMarkdownCodeFence(neutralizeGitHubMentions(raw))
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function formatActionLogEntryLine(entry: SerializedMatchAction, idx: number): string {
  const details: string[] = [];
  for (const [k, v] of Object.entries(entry)) {
    if (k === "type" || k === "side" || v === undefined || v === null) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      details.push(`${k}=${String(v)}`);
    }
    if (details.length >= 4) break;
  }
  const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  return `${idx}. [${entry.side}] \`${entry.type}\`${suffix}`;
}

function formatCombatLogEntryLine(entry: BugReportCombatLogEntry, idx: number): string {
  const targets =
    entry.targets.length > 0
      ? entry.targets
          .map(
            (t) =>
              `${t.code}:${t.outcome}${t.bloodPlaced ? ` +${t.bloodPlaced}B` : ""}`
          )
          .join(", ")
      : entry.outcome ?? "resolved";
  return `${idx}. T${entry.turn} ${entry.attacker} -> ${entry.weapon} vs ${entry.target} [${targets}]`;
}

function sanitizeEmbeddedPayloadUserStrings(
  obj: BugReportPayload
): BugReportPayload {
  const sanitizeStr = (s: string): string => neutralizeGitHubMentions(s);
  return {
    ...obj,
    title: sanitizeStr(obj.title),
    notes: sanitizeStr(obj.notes),
    note: sanitizeStr(obj.note),
    ...(obj.reporter ? { reporter: sanitizeStr(obj.reporter) } : {}),
  };
}

function buildIssueHeaderMarkdown(
  payload: BugReportPayload,
  maxNotesChars = 4000
): string {
  const safeNotes = payload.notes
    ? guardMarkdownCodeFence(
        neutralizeGitHubMentions(clampText(payload.notes, maxNotesChars))
      )
    : "_(No description provided)_";
  const safeReporter = payload.reporter
    ? escapeTableCell(payload.reporter)
    : "_Anonymous_";
  const safeSummary = escapeTableCell(payload.title);

  const cfg: MatchConfig | null = payload.matchConfig;
  const modeDisplay = cfg
    ? `${cfg.scenarioName} (\`${cfg.scenarioId}\`)${
        cfg.provingGround ? " [Proving Ground]" : ""
      }`
    : "Standalone Sandbox";
  const boardDisplay = `${payload.board.width}"×${payload.board.height}"${
    cfg ? ` • ${cfg.archetype} • ${cfg.symmetry}` : ""
  }`;
  const seedDisplay = payload.seed !== null ? String(payload.seed) : "unseeded";
  const ctrlDisplay = cfg?.controllers
    ? `South: ${formatControllerLabel(
        cfg.controllers.south
      )} / North: ${formatControllerLabel(cfg.controllers.north)}`
    : "Sandbox (Human)";

  const activeUnitDisplay = payload.activeUnit
    ? `${payload.activeUnit.code} ${payload.activeUnit.name} (\`${payload.activeUnit.id}\`, ${payload.activeUnit.side})`
    : "None";

  const actDisplay = payload.activeActivation
    ? [
        `move=${payload.activeActivation.moveUsed ? "yes" : "no"} (${payload.activeActivation.moveUsedInches}")`,
        `dash=${payload.activeActivation.dashUsed ? (payload.activeActivation.dashPassed ? "pass" : "used") : "no"}`,
        `shoot=${payload.activeActivation.shootUsed ? "yes" : "no"}`,
        `fight=${payload.activeActivation.fightUsed ? "yes" : "no"}`,
        ...(payload.activeActivation.declaredChargeTargetId
          ? [
              `charge=${payload.activeActivation.declaredChargeTargetId} (${
                payload.activeActivation.chargeSucceeded === null
                  ? "pending"
                  : payload.activeActivation.chargeSucceeded
                  ? "ok"
                  : "failed"
              })`,
            ]
          : []),
      ].join(", ")
    : "None";

  const reactionDisplay = payload.pendingReactionSummary
    ? `${payload.pendingReactionSummary.kind}${
        payload.pendingReactionSummary.step
          ? ` / ${payload.pendingReactionSummary.step}`
          : ""
      } (awaiting ${payload.pendingReactionSummary.awaitingSide}, actor=${
        payload.pendingReactionSummary.actorUnitId
      }${
        payload.pendingReactionSummary.targetUnitId
          ? `, target=${payload.pendingReactionSummary.targetUnitId}`
          : ""
      })`
    : "None";

  const deedsDisplay =
    payload.claimedDeeds.length > 0
      ? payload.claimedDeeds
          .map((d) => `${d.deedName} (${d.side}, T${d.turn}, +${d.vp}VP)`)
          .join("; ")
      : "None";

  const env = payload.environment;
  const lines: string[] = [
    "## Reporter Notes",
    `- **Summary:** ${safeSummary}`,
    `- **Reporter:** ${safeReporter}`,
    "",
    safeNotes,
    "",
    "## Match & Environment",
    "| Field | Value |",
    "| --- | --- |",
    `| **App / Rules** | \`${escapeTableCell(env.appVersion)}\` • Rules \`${escapeTableCell(env.rulesVersion)}\` |`,
    `| **Captured At** | \`${escapeTableCell(env.timestamp)}\` |`,
    `| **Page / Query** | \`${escapeTableCell(env.pagePath)}\` |`,
    `| **Viewport / Client** | \`${escapeTableCell(env.viewport)}\` • ${escapeTableCell(env.browserOs)} |`,
    `| **Scenario / Mode** | ${escapeTableCell(modeDisplay)} |`,
    `| **Board / Map** | ${escapeTableCell(boardDisplay)} • Seed \`${seedDisplay}\` |`,
    `| **Controllers** | ${escapeTableCell(ctrlDisplay)} |`,
    `| **Turn / Phase** | \`T${payload.turn}/${payload.maxTurns}\` • \`${escapeTableCell(payload.phase)}\` • Active Side: \`${payload.activeSide ?? "none"}\` |`,
    `| **Active Unit** | ${escapeTableCell(activeUnitDisplay)} |`,
    `| **Active Activation** | ${escapeTableCell(actDisplay)} |`,
    `| **Pending Reaction** | ${escapeTableCell(reactionDisplay)} |`,
    `| **VP / Morale** | South ${payload.vp.south} VP (Deeds ${payload.deedsVp.south}, ${payload.morale.south.status}) vs North ${payload.vp.north} VP (Deeds ${payload.deedsVp.north}, ${payload.morale.north.status}) |`,
    `| **Claimed Deeds** | ${escapeTableCell(deedsDisplay)} |`,
    "",
  ];

  // Compact unit table (cap display rows to 32 so header stays compact)
  lines.push(`## Units (${payload.unitsSnapshot.length})`);
  if (payload.unitsSnapshot.length === 0) {
    lines.push("_(No deployed or queued units)_");
  } else {
    lines.push("| ID | Unit | Side | Pos (x, y, z) | Status / Flags | Markers |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    const shownUnits = payload.unitsSnapshot.slice(0, 32);
    for (const u of shownUnits) {
      const pos = u.deployed
        ? `(${u.x.toFixed(1)}, ${u.y.toFixed(1)}, ${u.z.toFixed(1)})`
        : "queued";
      const flagBits: string[] = [u.status];
      if (u.down && u.status !== "down") flagBits.push("down");
      if (u.outOfAction && u.status !== "ooa") flagBits.push("outOfAction");
      if (u.activated) flagBits.push("activated");
      if (u.toughSpent) flagBits.push("toughSpent");
      const markerBits = Object.entries(u.markers).map(([k, v]) => `${k}:${v}`);
      if (u.scenarioCounter) {
        markerBits.push(`${u.scenarioCounter.label}:${u.scenarioCounter.count}`);
      }
      lines.push(
        `| \`${escapeTableCell(u.id)}\` | ${escapeTableCell(`${u.code} ${u.name}`)} | ${u.side} | \`${pos}\` | ${escapeTableCell(flagBits.join(", "))} | ${escapeTableCell(markerBits.join(", ") || "—")} |`
      );
    }
    if (payload.unitsSnapshot.length > shownUnits.length) {
      lines.push(
        `_… +${payload.unitsSnapshot.length - shownUnits.length} additional units in JSON below_`
      );
    }
  }
  lines.push("");

  // Recent actionLog (last 15) & combatLogTail (last 15)
  const recentActions = payload.actionLog.slice(-15);
  const recentCombat = payload.combatLogTail.slice(0, 15);
  lines.push("## Recent Logs");
  lines.push(
    `**Action Log (showing last ${recentActions.length} of ${payload.actionLog.length}):**`
  );
  if (recentActions.length === 0) {
    lines.push("- _(empty)_");
  } else {
    const startIdx = payload.actionLog.length - recentActions.length + 1;
    for (let i = 0; i < recentActions.length; i++) {
      lines.push(
        `- ${escapeTableCell(formatActionLogEntryLine(recentActions[i]!, startIdx + i))}`
      );
    }
  }
  lines.push("");
  lines.push(
    `**Combat Log (showing ${recentCombat.length} of ${payload.combatLogTail.length}):**`
  );
  if (recentCombat.length === 0) {
    lines.push("- _(empty)_");
  } else {
    for (let i = 0; i < recentCombat.length; i++) {
      lines.push(
        `- ${escapeTableCell(formatCombatLogEntryLine(recentCombat[i]!, i + 1))}`
      );
    }
  }

  return lines.join("\n");
}

function wrapEmbeddedJsonBlock(jsonContent: string): string {
  return [
    "<details>",
    "<summary>Machine-Readable BugReport JSON (schemaVersion: 1)</summary>",
    "",
    "```json",
    escapeJsonFenceBreakouts(jsonContent),
    "```",
    "</details>",
  ].join("\n");
}

export function formatBugReportGitHubIssue(
  payload: BugReportPayload
): FormattedGitHubBugIssue {
  const safeBaseTitle = neutralizeGitHubMentions(
    payload.title.replace(/\s+/g, " ").trim()
  );
  const rawTitle = safeBaseTitle.startsWith("[In-App Bug]")
    ? safeBaseTitle
    : `[In-App Bug] ${safeBaseTitle}`;
  const title = clampText(rawTitle, MAX_FORMATTED_TITLE_LENGTH);

  let header = buildIssueHeaderMarkdown(payload);
  if (header.length > GITHUB_ISSUE_BODY_MAX_CHARS - 2000) {
    header = buildIssueHeaderMarkdown(payload, 800);
  }
  if (header.length > GITHUB_ISSUE_BODY_MAX_CHARS - 1000) {
    header = clampText(header, GITHUB_ISSUE_BODY_MAX_CHARS - 1000);
  }

  const assemble = (jsonStr: string): string =>
    `${header}\n\n${wrapEmbeddedJsonBlock(jsonStr)}`;

  // Tier 0: minified full JSON copy
  const tier0Copy = sanitizeEmbeddedPayloadUserStrings(payload);
  const tier0Json = JSON.stringify(tier0Copy);
  const tier0Body = assemble(tier0Json);
  if (tier0Body.length <= GITHUB_ISSUE_BODY_MAX_CHARS) {
    return { title, body: tier0Body, truncatedTier: 0 };
  }

  // Tier 1: trim embedded actionLog to last 40 and combatLogTail to last 20
  const origActions = tier0Copy.actionLog.length;
  const origCombat = tier0Copy.combatLogTail.length;
  const trimmedActions = tier0Copy.actionLog.slice(-40);
  const trimmedCombat = tier0Copy.combatLogTail.slice(0, 20);
  const tier1Copy: BugReportPayload = {
    ...tier0Copy,
    actionLog: trimmedActions,
    combatLogTail: trimmedCombat,
    compactionNotice: `Tier 1 compaction: trimmed actionLog (${origActions} -> ${trimmedActions.length}) and combatLogTail (${origCombat} -> ${trimmedCombat.length}).`,
  };
  const tier1Json = JSON.stringify(tier1Copy);
  const tier1Body = assemble(tier1Json);
  if (tier1Body.length <= GITHUB_ISSUE_BODY_MAX_CHARS) {
    return { title, body: tier1Body, truncatedTier: 1 };
  }

  // Tier 2: omit static terrain polygon arrays when matchConfig?.seed != null
  const isSeeded =
    tier1Copy.matchConfig?.seed != null || tier1Copy.seed != null;
  let workingCopy: BugReportPayload = tier1Copy;
  let workingJson = tier1Json;
  if (isSeeded) {
    const omittedCount =
      (tier1Copy.terrain?.length ?? 0) +
      (tier1Copy.customTerrain?.length ?? 0);
    const tier2Copy: BugReportPayload = { ...tier1Copy };
    delete tier2Copy.terrain;
    delete tier2Copy.customTerrain;
    tier2Copy.terrainOmittedCount = omittedCount;
    tier2Copy.compactionNotice = `Tier 2 compaction: trimmed actionLog (${origActions} -> ${trimmedActions.length}), combatLogTail (${origCombat} -> ${trimmedCombat.length}), and omitted ${omittedCount} seeded terrain polygons (reproducible from seed + matchConfig).`;
    const tier2Json = JSON.stringify(tier2Copy);
    const tier2Body = assemble(tier2Json);
    if (tier2Body.length <= GITHUB_ISSUE_BODY_MAX_CHARS) {
      return { title, body: tier2Body, truncatedTier: 2 };
    }
    workingCopy = tier2Copy;
    workingJson = tier2Json;
  }

  // Tier 3: hard-truncate embedded JSON cleanly with closing notice so body.length <= 62,000 always holds
  const closingNotice = `\n/* [Tier 3 truncated: embedded JSON exceeded ${GITHUB_ISSUE_BODY_MAX_CHARS}-char GitHub Issue budget (original ${workingJson.length} chars; schemaVersion: ${workingCopy.schemaVersion}). Use Copy JSON / Download .json for the full untruncated payload.] */`;
  const emptyWrapperLen = assemble("").length;
  const maxJsonChars = Math.max(
    0,
    GITHUB_ISSUE_BODY_MAX_CHARS - emptyWrapperLen - closingNotice.length
  );
  let escapedFull = escapeJsonFenceBreakouts(workingJson);
  if (escapedFull.length > maxJsonChars) {
    escapedFull = escapedFull.slice(0, maxJsonChars);
  }
  // Avoid ending on a dangling backslash or partial backtick sequence
  escapedFull = escapedFull.replace(/[\\`]+$/, "");
  const tier3Body = `${header}\n\n<details>\n<summary>Machine-Readable BugReport JSON (schemaVersion: 1)</summary>\n\n\`\`\`json\n${escapedFull}${closingNotice}\n\`\`\`\n</details>`;
  const finalBody =
    tier3Body.length <= GITHUB_ISSUE_BODY_MAX_CHARS
      ? tier3Body
      : tier3Body.slice(0, GITHUB_ISSUE_BODY_MAX_CHARS);

  return {
    title,
    body: finalBody,
    truncatedTier: 3,
  };
}

function resolveBugRelayUrl(override?: string): string {
  if (override && override.trim()) return override.trim();
  const metaEnv = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  )?.env;
  const envUrl = metaEnv?.VITE_BUG_RELAY_URL?.trim();
  return envUrl || DEFAULT_BUG_RELAY_URL;
}

export async function submitBugReportToRelay(
  payload: BugReportPayload,
  options: SubmitBugReportOptions = {}
): Promise<SubmitBugReportResult> {
  const endpoint = resolveBugRelayUrl(options.endpointUrl);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return {
      ok: false,
      error:
        "Fetch API unavailable in this environment. Use Copy JSON or Download .json.",
    };
  }

  const formatted = formatBugReportGitHubIssue(payload);
  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const schedule =
    typeof window !== "undefined" && typeof window.setTimeout === "function"
      ? window.setTimeout.bind(window)
      : setTimeout;
  const cancel =
    typeof window !== "undefined" && typeof window.clearTimeout === "function"
      ? window.clearTimeout.bind(window)
      : clearTimeout;
  const timerId = controller
    ? schedule(() => controller.abort(), timeoutMs)
    : null;

  try {
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        schemaVersion: payload.schemaVersion,
        title: formatted.title,
        body: formatted.body,
        notes: payload.notes,
        reporter: payload.reporter ?? "",
        truncatedTier: formatted.truncatedTier,
        website: options.website ?? "",
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    let data: Record<string, unknown> | null = null;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = null;
    }

    if (
      response.ok &&
      data &&
      data.ok === true &&
      typeof data.issueNumber === "number" &&
      typeof data.issueUrl === "string"
    ) {
      return {
        ok: true,
        issueNumber: data.issueNumber,
        issueUrl: data.issueUrl,
      };
    }

    const retryAfterSec =
      typeof data?.retryAfterSec === "number" &&
      Number.isFinite(data.retryAfterSec)
        ? Math.max(1, Math.round(data.retryAfterSec))
        : undefined;
    const serverError =
      typeof data?.error === "string" && data.error.trim()
        ? data.error.trim()
        : `Bug relay returned HTTP ${response.status}.`;
    return {
      ok: false,
      error: serverError,
      ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
    };
  } catch (err) {
    const isAbort =
      err instanceof Error &&
      (err.name === "AbortError" || /aborted|timeout/i.test(err.message));
    if (isAbort) {
      return {
        ok: false,
        error: `Submission timed out after ${Math.round(
          timeoutMs / 1000
        )}s. Please use Copy JSON or Download .json.`,
      };
    }
    return {
      ok: false,
      error:
        "Could not reach bug relay (offline or blocked). Please use Copy JSON or Download .json.",
    };
  } finally {
    if (timerId !== null) {
      cancel(timerId);
    }
  }
}

function clampIssueTitle(raw: string, maxLen = MAX_LEGACY_TITLE_LENGTH): string {
  if (raw.length <= maxLen) return raw;
  return `${raw.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Legacy URL-based GitHub Issue payload builder (preserved for backward compatibility).
 */
export function buildGitHubBugIssuePayload(
  options: GitHubBugIssuePayloadOptions
): GitHubBugIssuePayload {
  const { bundle } = options;
  const maxUrlLength = options.maxUrlLength ?? GITHUB_ISSUE_URL_MAX_LENGTH;
  const cleanNote = (options.note ?? bundle.note ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const seedDisplay = bundle.seed !== null ? String(bundle.seed) : "sandbox";

  const title = cleanNote
    ? clampIssueTitle(`[${bundle.appVersion}] ${cleanNote}`)
    : `[${bundle.appVersion}] Bug Report (Seed ${seedDisplay}, T${bundle.turn} ${bundle.phase})`;

  const versionBadge =
    bundle.appVersion === "v0.1-alpha" && bundle.rulesVersion === "v1.1"
      ? APP_VERSION_BADGE_TEXT
      : `${bundle.appVersion} • Rules ${bundle.rulesVersion}`;

  const headerMarkdown = [
    "### Tester Note",
    cleanNote || "_(Describe what happened or felt off)_",
    "",
    `**Match Snapshot:** \`${versionBadge}\` • Seed \`${seedDisplay}\` • \`T${bundle.turn} ${bundle.phase}\` • \`${bundle.actionLog.length} actions\` • \`${bundle.unitsSnapshot.length} units\``,
  ].join("\n");

  const rawJson = options.serializedJson ?? serializeBugReportBundle(bundle);
  const detailsMarkdown = [
    "<details>",
    "<summary>📋 Bug Replay JSON (click to expand)</summary>",
    "",
    "```json",
    rawJson,
    "```",
    "</details>",
  ].join("\n");

  const fullMarkdown = `${headerMarkdown}\n\n${detailsMarkdown}`;
  const encodedTitle = encodeURIComponent(title);
  const fullUrl = `${GITHUB_ISSUES_NEW_URL}?title=${encodedTitle}&body=${encodeURIComponent(
    fullMarkdown
  )}`;

  if (fullUrl.length <= maxUrlLength) {
    return {
      title,
      headerMarkdown,
      detailsMarkdown,
      fullMarkdown,
      issueUrl: fullUrl,
      clipboardText: fullMarkdown,
      embeddedInUrl: true,
    };
  }

  const overflowBody = `${headerMarkdown}\n\n> 📋 **Bug Replay JSON block copied to your clipboard** (snapshot exceeds GitHub URL limit) — click below this line and press **Ctrl+V**!\n\n`;
  const overflowUrl = `${GITHUB_ISSUES_NEW_URL}?title=${encodedTitle}&body=${encodeURIComponent(
    overflowBody
  )}`;

  return {
    title,
    headerMarkdown,
    detailsMarkdown,
    fullMarkdown,
    issueUrl: overflowUrl,
    clipboardText: detailsMarkdown,
    embeddedInUrl: false,
  };
}
