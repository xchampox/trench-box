import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { computeStraightLinePullDestination } from "../src/engine/combat";
import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  doesImpassableOrBarrierBlockAtZ,
  getEffectiveSilhouetteHeight,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
} from "../src/engine/geometry";
import {
  initializeScenarioMatch,
  isFootprintCleanAgainstSunkenTrenches,
  resolveSafeStraightLineDisplacement,
  validateDeploymentPlacement,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  CombatLogEntry,
  MatchState,
  SerializedMatchAction,
  TerrainPiece,
} from "../src/engine/types";
import {
  applyMatchAction,
  extractUnitCombatActions,
  generateMap,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  RESOLVE_LEDGE_FALL,
  resolveMultiStepCombatPreInjury,
  STARTER_WARBAND_PRESETS_V1_1,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { runHeadlessFuzzMatch } from "../src/rulesets/v1_0/matchFuzzer";
import {
  buildBugReportPayload,
  DEFAULT_BUG_RELAY_URL,
  formatBugReportGitHubIssue,
  GITHUB_ISSUE_BODY_MAX_CHARS,
  neutralizeGitHubMentions,
  submitBugReportToRelay,
  type BugReportPayload,
  type SubmitBugReportResult,
} from "../src/ui/bugReport";
import { TopBar } from "../src/ui/topBar";
import bugRelayWorker, {
  handleBugRelayRequest,
  resetRateLimitStoreForTests,
  type BugRelayEnv,
} from "../workers/bug-relay/src/index";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeRichTestState(): MatchState {
  const store = new EngineStore(v1_0Ruleset);
  const southRoster = instantiateStarterWarbandPreset(
    v1_0Ruleset,
    STARTER_WARBAND_PRESETS_V1_1[0].id,
    "south",
    { deterministicIds: true }
  );
  const northRoster = instantiateStarterWarbandPreset(
    v1_0Ruleset,
    STARTER_WARBAND_PRESETS_V1_1[1].id,
    "north",
    { deterministicIds: true }
  );

  store.applyMatchStateMutation((draft) => {
    draft.turn = 2;
    draft.maxTurns = 4;
    draft.activeSide = "south";
    draft.rosters.south = southRoster;
    draft.rosters.north = northRoster;
    draft.matchConfig = {
      scenarioId: "relic_hunt",
      scenarioName: "Relic Hunt",
      seed: 7302,
      archetype: "decimated_ruins",
      symmetry: "rotational_180",
      controllers: { south: "human", north: "ai" },
      provingGround: false,
    };
    draft.vp = { south: 5, north: 3 };
    draft.deedsVp = { south: 2, north: 1 };

    const s0 = southRoster.profiles[0]!;
    const s1 = southRoster.profiles[1]!;
    const n0 = northRoster.profiles[0]!;

    draft.units[s0.id] = {
      unitId: s0.id,
      x: 12.5,
      y: 16.0,
      z: 3.0,
      rot: 0,
      markers: { blood: 2, blessing: 1 },
      flags: ["activated", "tough_spent"],
    };
    draft.units[n0.id] = {
      unitId: n0.id,
      x: 13.4,
      y: 16.2,
      z: 3.0,
      rot: 180,
      markers: { blood: 1, infection: 2 },
      flags: ["down"],
    };

    draft.activeActivation = {
      unitId: s0.id,
      refereeOverride: false,
      downDecision: "none",
      stoodUpFromDown: false,
      movementSlot: "charge",
      moveAllowanceInches: 9,
      moveUsedInches: 6.5,
      declaredChargeTargetId: n0.id,
      chargeSucceeded: true,
      chargeTargetIds: [n0.id],
      chargeBonusRoll: 4,
      dashAttempted: true,
      dashPassed: true,
      dashFailedEndPending: false,
      dashAllowanceInches: 6,
      dashUsedInches: 0,
      activeDragMode: "move",
      shootUsed: false,
      shootWasAssault: false,
      shootWasHeavy: false,
      fightUsed: true,
      spellsCastIds: [],
      taediumRiskyPending: false,
      appliedTriggers: [],
    };
    draft.pendingReaction = {
      id: "rx_ledge_1",
      kind: "combat_ledge_fall",
      awaitingSide: "north",
      actorUnitId: s0.id,
      targetUnitId: n0.id,
      payload: { step: "ledge_fall_roll" },
    };
    draft.scenarioState = {
      phase: "activation",
      startingMoraleCount: {
        south: southRoster.profiles.length,
        north: northRoster.profiles.length,
      },
      reinforcementQueueBySide: { south: [s1.id], north: [] },
      unitScenarioCounters: {
        [s0.id]: { label: "Reliquary", count: 1, tone: "amber" },
      },
      moralePhase: {
        turn: 1,
        checkedSides: { south: true, north: true },
        passedSides: { south: true, north: false },
        turnScored: true,
      },
      claimedDeeds: {
        bloodletting: {
          deedId: "bloodletting",
          deedName: "Bloodletting",
          side: "south",
          turn: 2,
          vp: 1,
        },
      },
      turnMeleeKillsByUnit: {},
      turnHistory: [],
    };
    draft.actionLog = [
      { type: "DECLARE_CHARGE", side: "south", unitId: s0.id, targetId: n0.id },
      { type: "COMMIT_FIGHT", side: "south", unitId: s0.id, targetId: n0.id },
    ];
    draft.combatLog = [
      {
        id: "cbt_1",
        turn: 2,
        kind: "melee",
        attackerId: s0.id,
        attackerLabel: `${s0.name} [${s0.code}]`,
        weaponOrSpellLabel: "Trench Club",
        targetLabel: `${n0.name} [${n0.code}]`,
        actionOutcome: "DOWN",
        targets: [
          {
            unitId: n0.id,
            code: n0.code,
            name: n0.name,
            outcome: "down",
            outcomeLabel: "DOWN",
            bloodPlaced: 1,
          },
        ],
      },
    ];
  });

  return store.getState();
}

function makeSyntheticTerrainList(count: number, vertsPerPoly = 24): TerrainPiece[] {
  const out: TerrainPiece[] = [];
  for (let i = 0; i < count; i++) {
    const pts = [];
    for (let v = 0; v < vertsPerPoly; v++) {
      const ang = (v / vertsPerPoly) * Math.PI * 2;
      pts.push({
        x: Number((10 + Math.cos(ang) * 1.5).toFixed(3)),
        y: Number((10 + Math.sin(ang) * 1.5).toFixed(3)),
      });
    }
    out.push({
      id: `syn_ter_${i}`,
      label: `Synthetic Wall Segment #${i} (Detailed Polygon Payload)`,
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 3.0,
      tags: ["blocking", "cover", "ruined_building", `synthetic_poly_${i}`],
      locked: false,
      points: pts,
    });
  }
  return out;
}

function extractFencedJsonFromBody(body: string): string {
  const match = /```json\n([\s\S]*?)\n```/.exec(body);
  assert.ok(match, "Expected ```json block in formatted GitHub Issue body");
  return match[1]!;
}

// Lightweight mock DOM harness for real TopBar popover controller testing in Node
interface MockNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  value: string;
  disabled: boolean;
  dataset: Record<string, string>;
  style: Record<string, string>;
  attributes: Map<string, string>;
  children: MockNode[];
  parentNode: MockNode | null;
  focused: boolean;
  classList: {
    add: (...names: string[]) => void;
    remove: (...names: string[]) => void;
    toggle: (name: string, force?: boolean) => boolean;
    contains: (name: string) => boolean;
  };
  addEventListener: (ev: string, fn: (e: unknown) => void) => void;
  removeEventListener: (ev: string, fn: (e: unknown) => void) => void;
  dispatch: (ev: string, payload?: Record<string, unknown>) => void;
  click: () => void;
  focus: () => void;
  select: () => void;
  remove: () => void;
  appendChild: (child: MockNode) => MockNode;
  contains: (target: unknown) => boolean;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  querySelector: (selector: string) => MockNode | null;
  querySelectorAll: (selector: string) => MockNode[];
  getBoundingClientRect: () => {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  };
}

function createMockNode(tagName: string, id = "", attrs: Record<string, string> = {}): MockNode {
  const classes = new Set<string>();
  const attrMap = new Map<string, string>(Object.entries(attrs));
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const dataset: Record<string, string> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      dataset[camel] = v;
    }
  }
  if (attrs.class) {
    for (const c of attrs.class.split(/\s+/).filter(Boolean)) classes.add(c);
  }

  let rawInnerHtml = "";
  let rawTextContent = "";

  const node: MockNode = {
    tagName: tagName.toUpperCase(),
    id: id || attrs.id || "",
    value: attrs.value ?? "",
    disabled: false,
    dataset,
    style: {},
    attributes: attrMap,
    children: [],
    parentNode: null,
    focused: false,
    get className() {
      return [...classes].join(" ");
    },
    set className(val: string) {
      classes.clear();
      for (const c of String(val).split(/\s+/).filter(Boolean)) classes.add(c);
    },
    get textContent() {
      return rawTextContent;
    },
    set textContent(val: string) {
      rawTextContent = String(val);
      rawInnerHtml = rawTextContent;
    },
    get innerHTML() {
      return rawInnerHtml;
    },
    set innerHTML(val: string) {
      rawInnerHtml = String(val);
      rawTextContent = rawInnerHtml.replace(/<[^>]+>/g, "");
      node.children = [];
      // Parse top-level / nested elements with id or data-* attributes needed by TopBar
      const tagRe = /<(button|input|textarea|div|span)\b([^>]*)>/gi;
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(rawInnerHtml)) !== null) {
        const t = m[1]!;
        const attrText = m[2] ?? "";
        const parsedAttrs: Record<string, string> = {};
        const aRe = /([\w-]+)="([^"]*)"/g;
        let am: RegExpExecArray | null;
        while ((am = aRe.exec(attrText)) !== null) {
          parsedAttrs[am[1]!] = am[2]!;
        }
        if (
          parsedAttrs.id ||
          Object.keys(parsedAttrs).some((k) => k.startsWith("data-"))
        ) {
          const child = createMockNode(t, parsedAttrs.id ?? "", parsedAttrs);
          child.parentNode = node;
          node.children.push(child);
        }
      }
    },
    classList: {
      add: (...names: string[]) => names.forEach((n) => classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      toggle: (name: string, force?: boolean) => {
        const next = force !== undefined ? force : !classes.has(name);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains: (name: string) => classes.has(name),
    },
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = listeners.get(ev) ?? [];
      list.push(fn);
      listeners.set(ev, list);
    },
    removeEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = listeners.get(ev);
      if (!list) return;
      listeners.set(
        ev,
        list.filter((f) => f !== fn)
      );
    },
    dispatch: (ev: string, payload: Record<string, unknown> = {}) => {
      const evt = {
        target: node,
        stopPropagation: () => {},
        preventDefault: () => {},
        ...payload,
      };
      for (const fn of listeners.get(ev) ?? []) {
        fn(evt);
      }
    },
    click: () => node.dispatch("click"),
    focus: () => {
      node.focused = true;
    },
    select: () => {},
    remove: () => {
      if (node.parentNode) {
        node.parentNode.children = node.parentNode.children.filter(
          (c) => c !== node
        );
        node.parentNode = null;
      }
    },
    appendChild: (child: MockNode) => {
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    contains: (target: unknown) => {
      if (target === node) return true;
      return node.children.some((c) => c.contains(target));
    },
    setAttribute: (k: string, v: string) => {
      attrMap.set(k, String(v));
      if (k === "id") node.id = String(v);
    },
    getAttribute: (k: string) => attrMap.get(k) ?? null,
    querySelector: (selector: string) => {
      return node.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll: (selector: string) => {
      const results: MockNode[] = [];
      const visit = (n: MockNode) => {
        for (const c of n.children) {
          if (selector.startsWith("#")) {
            if (c.id === selector.slice(1)) results.push(c);
          } else if (selector.startsWith("[") && selector.endsWith("]")) {
            const attrName = selector.slice(1, -1);
            if (c.attributes.has(attrName)) results.push(c);
          }
          visit(c);
        }
      };
      visit(node);
      return results;
    },
    getBoundingClientRect: () => ({
      top: 10,
      bottom: 42,
      left: 800,
      right: 920,
      width: 120,
      height: 32,
    }),
  };
  return node;
}

describe("Milestone M7E.4 — CI MapGen Determinism & Zero-Account Bug Report Relay", () => {
  it("1. BugReportPayload enrichment, @mention neutralization, fence guard & progressive <= 62,000-char Tier 0 -> 1 -> 2 -> 3 compaction", async () => {
    const state = makeRichTestState();

    // 1A. Rich payload enrichment + auto-derived title + query token stripping
    const payload = buildBugReportPayload(state, {
      ruleset: v1_0Ruleset,
      title: "",
      notes:
        "Ledge fall skipped Tough for @octocat and @admin!\nSecond line with ```json\nfake fence\n``` inside.",
      reporter: "discord:@player123",
      env: {
        pagePath:
          "/trench-box/?bench=scenarios_v1_1&token=supersecret123&demo=1#frag",
        viewportWidth: 1536,
        viewportHeight: 864,
        devicePixelRatio: 1.25,
        browserOs: "Chrome 131 / Windows",
      },
    });

    assert.equal(payload.schemaVersion, 1);
    assert.equal(
      payload.title,
      "Ledge fall skipped Tough for @octocat and @admin!"
    );
    assert.equal(payload.reporter, "discord:@player123");
    assert.equal(
      payload.environment.pagePath,
      "/trench-box/?bench=scenarios_v1_1&demo=1",
      "Sensitive query params (token) and URL hash fragments must be stripped"
    );
    assert.equal(payload.environment.viewport, "1536x864 @1.25x");
    assert.equal(payload.activeSide, "south");
    assert.ok(payload.activeUnit);
    assert.ok(payload.activeActivation);
    assert.equal(payload.activeActivation.moveUsed, true);
    assert.equal(payload.activeActivation.dashUsed, true);
    assert.equal(payload.activeActivation.fightUsed, true);
    assert.equal(payload.activeActivation.chargeSucceeded, true);
    assert.ok(payload.pendingReactionSummary);
    assert.equal(payload.pendingReactionSummary.kind, "combat_ledge_fall");
    assert.equal(payload.pendingReactionSummary.step, "ledge_fall_roll");
    assert.equal(payload.claimedDeeds.length, 1);
    assert.equal(payload.claimedDeeds[0]!.deedName, "Bloodletting");
    assert.ok(
      payload.unitsSnapshot.some((u) => u.queuedReinforcement && !u.deployed),
      "Queued reinforcement units must appear in unitsSnapshot"
    );
    assert.ok(
      payload.unitsSnapshot.some((u) => u.toughSpent && u.scenarioCounter?.count === 1),
      "Unit flags (toughSpent) and scenario counters must appear in unitsSnapshot"
    );

    // Tier 0 formatting + @mention neutralization + zero "AI" branding
    const tier0 = formatBugReportGitHubIssue(payload);
    assert.equal(tier0.truncatedTier, 0);
    assert.ok(tier0.body.length <= GITHUB_ISSUE_BODY_MAX_CHARS);
    assert.ok(tier0.title.startsWith("[In-App Bug] "));
    assert.doesNotMatch(tier0.title, /(^|[^\w/@])@octocat/);
    assert.doesNotMatch(tier0.body, /(^|[^\w/@])@octocat/);
    assert.doesNotMatch(tier0.body, /(^|[^\w/@])@admin/);
    assert.doesNotMatch(tier0.body, /(^|[^\w/@])@player123/);
    assert.ok(tier0.body.includes("Sparring Bot"));
    assert.doesNotMatch(tier0.body, /\bNorth:\s*AI\b/);
    assert.ok(
      tier0.body.includes(
        "<summary>Machine-Readable BugReport JSON (schemaVersion: 1)</summary>"
      )
    );
    // Email addresses preserved intact by mention neutralizer
    assert.equal(
      neutralizeGitHubMentions("contact test@example.com and @someone"),
      "contact test@example.com and @\u200Bsomeone"
    );
    // Embedded Tier 0 JSON must still parse cleanly even when user typed ``` fences!
    const parsedT0 = JSON.parse(
      extractFencedJsonFromBody(tier0.body)
    ) as BugReportPayload;
    assert.equal(parsedT0.schemaVersion, 1);
    assert.equal(parsedT0.actionLog.length, 2);

    // 1B. Tier 1 compaction: giant actionLog + combatLog (> 62,000 chars) trims logs while preserving original payload
    const stateT1 = structuredClone(state);
    const bigActionLog: SerializedMatchAction[] = [];
    for (let i = 0; i < 320; i++) {
      bigActionLog.push({
        type: "MOVE_UNIT",
        side: i % 2 === 0 ? "south" : "north",
        unitId: `u_${i}`,
        detail: `Move step ${i} along trench wall segment ${"x".repeat(160)}`,
      });
    }
    const bigCombatLog: CombatLogEntry[] = [];
    for (let i = 0; i < 45; i++) {
      bigCombatLog.push({
        id: `cbt_big_${i}`,
        turn: 2,
        kind: "ranged",
        attackerId: "u_a",
        attackerLabel: `Shooter ${i}`,
        weaponOrSpellLabel: "Bolt Action Rifle",
        targetLabel: `Target ${i}`,
        actionOutcome: "MINOR",
        targets: [
          {
            unitId: "u_b",
            code: "T1",
            name: `Target ${i}`,
            outcome: "minor",
            outcomeLabel: "MINOR",
            bloodPlaced: 1,
          },
        ],
      });
    }
    stateT1.actionLog = bigActionLog;
    stateT1.combatLog = bigCombatLog;
    const payloadT1 = buildBugReportPayload(stateT1, {
      notes: "Oversized action and combat logs test",
    });
    const tier1 = formatBugReportGitHubIssue(payloadT1);
    assert.equal(tier1.truncatedTier, 1);
    assert.ok(
      tier1.body.length <= GITHUB_ISSUE_BODY_MAX_CHARS,
      `Tier 1 body length ${tier1.body.length} exceeded ${GITHUB_ISSUE_BODY_MAX_CHARS}`
    );
    const parsedT1 = JSON.parse(
      extractFencedJsonFromBody(tier1.body)
    ) as BugReportPayload;
    assert.equal(parsedT1.actionLog.length, 40);
    assert.equal(parsedT1.combatLogTail.length, 20);
    assert.match(parsedT1.compactionNotice ?? "", /Tier 1/);
    // Original payload stays 100% untruncated for Copy JSON / Download .json!
    assert.equal(payloadT1.actionLog.length, 320);
    assert.equal(payloadT1.combatLogTail.length, 45);

    // 1C. Tier 2 compaction: seeded match with massive terrain polygons (> 65KB) omits terrain polygons in embedded copy
    const stateT2 = structuredClone(state);
    stateT2.terrain = makeSyntheticTerrainList(95, 24);
    const payloadT2 = buildBugReportPayload(stateT2, {
      notes: "Seeded oversized terrain test",
    });
    const tier2 = formatBugReportGitHubIssue(payloadT2);
    assert.equal(tier2.truncatedTier, 2);
    assert.ok(
      tier2.body.length <= GITHUB_ISSUE_BODY_MAX_CHARS,
      `Tier 2 body length ${tier2.body.length} exceeded ${GITHUB_ISSUE_BODY_MAX_CHARS}`
    );
    const parsedT2 = JSON.parse(
      extractFencedJsonFromBody(tier2.body)
    ) as BugReportPayload;
    assert.equal(parsedT2.terrain, undefined);
    assert.equal(parsedT2.terrainOmittedCount, 95);
    assert.equal(payloadT2.terrain?.length, 95, "Original payload terrain must stay untruncated");

    // 1D. Tier 3 compaction: unseeded massive terrain (> 80KB) hard-truncates embedded JSON cleanly <= 62,000 chars
    const stateT3 = structuredClone(state);
    stateT3.matchConfig = null;
    stateT3.terrain = makeSyntheticTerrainList(110, 28);
    const payloadT3 = buildBugReportPayload(stateT3, {
      notes: "Unseeded giant custom terrain test",
    });
    const tier3 = formatBugReportGitHubIssue(payloadT3);
    assert.equal(tier3.truncatedTier, 3);
    assert.ok(
      tier3.body.length <= GITHUB_ISSUE_BODY_MAX_CHARS,
      `Tier 3 body length ${tier3.body.length} exceeded ${GITHUB_ISSUE_BODY_MAX_CHARS}`
    );
    assert.match(tier3.body, /Tier 3 truncated/);
    assert.equal(payloadT3.terrain?.length, 110, "Original unseeded payload must stay untruncated");

    // 1E. submitBugReportToRelay client wrapper with mocked fetchImpl
    let capturedUrl = "";
    const okRes = await submitBugReportToRelay(payload, {
      fetchImpl: (async (input: RequestInfo | URL) => {
        capturedUrl = String(input);
        return new Response(
          JSON.stringify({
            ok: true,
            issueNumber: 123,
            issueUrl: "https://github.com/xchampox/trench-box/issues/123",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch,
    });
    assert.equal(capturedUrl, DEFAULT_BUG_RELAY_URL);
    assert.deepEqual(okRes, {
      ok: true,
      issueNumber: 123,
      issueUrl: "https://github.com/xchampox/trench-box/issues/123",
    });

    const rlRes = await submitBugReportToRelay(payload, {
      endpointUrl: "https://custom-relay.example/report-bug",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error: "Too many requests",
            retryAfterSec: 42,
          }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        )) as typeof fetch,
    });
    assert.deepEqual(rlRes, {
      ok: false,
      error: "Too many requests",
      retryAfterSec: 42,
    });
  });

  it("2. Cloudflare Worker relay: /health zero-token-leak, CORS 403, honeypot, empty-note 400, 512KB 413, per-IP 429, 201 create & 422 label-fallback retry", async () => {
    resetRateLimitStoreForTests();
    const fakeSecret = "github_pat_FAKE_UNIT_TEST_SECRET_DO_NOT_LEAK_999";
    const env: BugRelayEnv = {
      GITHUB_PAT: fakeSecret,
      GITHUB_REPO: "xchampox/trench-box",
    };

    // 2A. GET /health (zero token leak!)
    const healthRes = await bugRelayWorker.fetch(
      new Request("https://trench-box-bug-relay.xchampox.workers.dev/health", {
        method: "GET",
        headers: { Origin: "https://xchampox.github.io" },
      }),
      env
    );
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.equal(healthText.includes(fakeSecret), false);
    assert.equal(healthText.includes("FAKE_UNIT_TEST"), false);
    const healthJson = JSON.parse(healthText) as Record<string, unknown>;
    assert.deepEqual(healthJson, {
      ok: true,
      service: "trench-box-bug-relay",
      hasToken: true,
    });
    assert.equal(
      healthRes.headers.get("Access-Control-Allow-Origin"),
      "https://xchampox.github.io"
    );

    // 2B. CORS preflight (allowed vs disallowed)
    const preflightOk = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:5173" },
      }),
      env
    );
    assert.equal(preflightOk.status, 204);
    assert.equal(
      preflightOk.headers.get("Access-Control-Allow-Origin"),
      "http://localhost:5173"
    );

    const preflightBlocked = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example.com" },
      }),
      env
    );
    assert.equal(preflightBlocked.status, 403);

    // 2C. Disallowed Origin on POST -> 403
    const postBlocked = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example.com",
        },
        body: JSON.stringify({ schemaVersion: 1, notes: "Valid note" }),
      }),
      env
    );
    assert.equal(postBlocked.status, 403);

    // 2D. Honeypot rejection -> 400
    const honeypotRes = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://xchampox.github.io",
        },
        body: JSON.stringify({
          schemaVersion: 1,
          notes: "Spam bot submission",
          website: "https://spam.example",
        }),
      }),
      env
    );
    assert.equal(honeypotRes.status, 400);

    // 2E. Empty notes/title -> 400
    const emptyRes = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://xchampox.github.io",
        },
        body: JSON.stringify({
          schemaVersion: 1,
          title: "[In-App Bug]  ",
          notes: "  ",
        }),
      }),
      env
    );
    assert.equal(emptyRes.status, 400);

    // 2F. Raw body > 512,000 bytes -> 413
    const hugeRes = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://xchampox.github.io",
        },
        body: JSON.stringify({
          schemaVersion: 1,
          notes: "x".repeat(520_000),
        }),
      }),
      env
    );
    assert.equal(hugeRes.status, 413);

    // 2G. Successful 201 GitHub Issue creation + server-side clamping & @mention neutralization
    const ghCalls: Array<{
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];
    const mockGhOkFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = new Headers(init?.headers);
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      ghCalls.push({
        url: String(input),
        headers: Object.fromEntries(hdrs.entries()),
        body: parsed,
      });
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/xchampox/trench-box/issues/42",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const rlStore = new Map<string, number[]>();
    const okRes = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://xchampox.github.io",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({
          schemaVersion: 1,
          title: `Charge failed vs @victim ${"A".repeat(250)}`,
          notes: "Details mentioning @otheruser",
          body: `Body mentioning @otheruser ${"B".repeat(70_000)}`,
        }),
      }),
      env,
      { fetchImpl: mockGhOkFetch, now: () => 1_000_000, rateLimitStore: rlStore }
    );
    assert.equal(okRes.status, 201);
    const okJson = (await okRes.json()) as Record<string, unknown>;
    assert.deepEqual(okJson, {
      ok: true,
      issueNumber: 42,
      issueUrl: "https://github.com/xchampox/trench-box/issues/42",
    });
    assert.equal(ghCalls.length, 1);
    assert.equal(
      ghCalls[0]!.url,
      "https://api.github.com/repos/xchampox/trench-box/issues"
    );
    assert.equal(ghCalls[0]!.headers["authorization"], `Bearer ${fakeSecret}`);
    assert.equal(ghCalls[0]!.headers["x-github-api-version"], "2022-11-28");
    assert.equal(ghCalls[0]!.headers["user-agent"], "trench-box-bug-relay");
    assert.deepEqual(ghCalls[0]!.body.labels, ["bug"]);
    const sentTitle = String(ghCalls[0]!.body.title);
    const sentBody = String(ghCalls[0]!.body.body);
    assert.ok(sentTitle.startsWith("[In-App Bug] "));
    assert.ok(sentTitle.length <= 200);
    assert.ok(sentBody.length <= 65_000);
    assert.doesNotMatch(sentTitle, /(^|[^\w/@])@victim/);
    assert.doesNotMatch(sentBody, /(^|[^\w/@])@otheruser/);

    // 2H. Per-IP rate limit: 5 allowed in 10 min, 6th returns 429 with retryAfterSec
    for (let i = 0; i < 4; i++) {
      const r = await handleBugRelayRequest(
        new Request("https://relay.test/report-bug", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://xchampox.github.io",
            "CF-Connecting-IP": "203.0.113.10",
          },
          body: JSON.stringify({
            schemaVersion: 1,
            notes: `Submission #${i + 2}`,
          }),
        }),
        env,
        {
          fetchImpl: mockGhOkFetch,
          now: () => 1_000_000 + (i + 1) * 1000,
          rateLimitStore: rlStore,
        }
      );
      assert.equal(r.status, 201);
    }

    const sixthRes = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://xchampox.github.io",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({
          schemaVersion: 1,
          notes: "Submission #6 should be rate limited",
        }),
      }),
      env,
      {
        fetchImpl: mockGhOkFetch,
        now: () => 1_010_000,
        rateLimitStore: rlStore,
      }
    );
    assert.equal(sixthRes.status, 429);
    const sixthJson = (await sixthRes.json()) as Record<string, unknown>;
    assert.equal(sixthJson.ok, false);
    assert.ok(
      typeof sixthJson.retryAfterSec === "number" &&
        sixthJson.retryAfterSec >= 500
    );
    assert.ok(sixthRes.headers.get("Retry-After"));

    // 2I. 422 label-fallback retry: retries once without `labels` and succeeds with 201
    const retryPayloads: Array<Record<string, unknown>> = [];
    const mockLabel422Fetch = (async (
      _input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      retryPayloads.push(body);
      if (retryPayloads.length === 1) {
        return new Response(
          JSON.stringify({
            message: "Validation Failed",
            errors: [{ resource: "Issue", field: "labels", code: "invalid" }],
          }),
          { status: 422, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          number: 99,
          html_url: "https://github.com/xchampox/trench-box/issues/99",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const retryRes = await handleBugRelayRequest(
      new Request("https://relay.test/report-bug", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://xchampox.github.io",
          "CF-Connecting-IP": "198.51.100.77",
        },
        body: JSON.stringify({
          schemaVersion: 1,
          notes: "Label fallback retry verification",
        }),
      }),
      env,
      {
        fetchImpl: mockLabel422Fetch,
        now: () => 2_000_000,
        rateLimitStore: new Map(),
      }
    );
    assert.equal(retryRes.status, 201);
    assert.equal(retryPayloads.length, 2);
    assert.deepEqual(retryPayloads[0]!.labels, ["bug"]);
    assert.equal("labels" in retryPayloads[1]!, false);
    assert.deepEqual(await retryRes.json(), {
      ok: true,
      issueNumber: 99,
      issueUrl: "https://github.com/xchampox/trench-box/issues/99",
    });
  });

  it("3. TopBar Report Bug popover DOM/controller flow, static zero-token scan, 0 unseeded Math.random() in mapgen & CI mapgen invariants", async () => {
    // 3A. Real TopBar controller flow with lightweight mock DOM
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const bodyNode = createMockNode("body");
    (globalThis as Record<string, unknown>).document = {
      body: bodyNode,
      createElement: (tag: string) => createMockNode(tag),
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      activeElement: null,
    };
    (globalThis as Record<string, unknown>).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      innerWidth: 1440,
      innerHeight: 900,
      devicePixelRatio: 1,
      location: { pathname: "/", search: "" },
      setTimeout,
      clearTimeout,
    };

    try {
      const store = new EngineStore(v1_0Ruleset);
      const container = createMockNode("div");

      let resolveDeferred!: (res: SubmitBugReportResult) => void;
      let submitCalls = 0;
      let nextMockFn: (
        payload: BugReportPayload
      ) => Promise<SubmitBugReportResult> = () =>
        new Promise<SubmitBugReportResult>((resolve) => {
          resolveDeferred = resolve;
        });

      const topBar = new TopBar(
        container as unknown as HTMLElement,
        store,
        {
          onFitBoard: () => {},
          onRequestClearTable: () => {},
          onOpenWarbandImport: () => {},
          onOpenMatchSetup: () => {},
          onSubmitBugReport: async (payload) => {
            submitCalls += 1;
            return nextMockFn(payload);
          },
        }
      );

      const reportBtn = container.querySelector("#tb-report-bug")!;
      const popover = bodyNode.querySelector("#tb-bug-popover")!;
      const titleInput = popover.querySelector("#tb-bug-title")!;
      const notesInput = popover.querySelector("#tb-bug-notes")!;
      const reporterInput = popover.querySelector("#tb-bug-reporter")!;
      const submitBtn = popover.querySelector("#tb-bug-submit")!;
      const statusEl = popover.querySelector("#tb-bug-status")!;

      // Open popover
      reportBtn.click();
      assert.equal(topBar.isBugReportOpen(), true);

      // Validation guard: empty title & notes blocks submission and focuses textarea
      titleInput.value = "";
      notesInput.value = "";
      submitBtn.click();
      await Promise.resolve();
      assert.equal(submitCalls, 0);
      assert.equal(notesInput.focused, true);
      assert.equal(statusEl.dataset.tone, "warn");
      assert.equal(statusEl.classList.contains("hidden"), false);
      assert.equal(topBar.isBugReportOpen(), true);

      // In-flight lock: double-click only dispatches 1 request while disabled & showing "Submitting…"
      titleInput.value = "Ledge fall skipped Tough";
      notesInput.value = "Model fell 3 inches and Tough did not trigger.";
      reporterInput.value = "Zan#1234";

      submitBtn.click();
      submitBtn.click();
      await Promise.resolve();
      assert.equal(submitCalls, 1);
      assert.equal(submitBtn.disabled, true);
      assert.equal(submitBtn.textContent, "Submitting…");

      // Mocked success -> emerald confirmation + Issue #77 link + cleared title/notes + popover stays open
      resolveDeferred({
        ok: true,
        issueNumber: 77,
        issueUrl: "https://github.com/xchampox/trench-box/issues/77",
      });
      await new Promise((r) => setTimeout(r, 0));

      assert.equal(submitBtn.disabled, false);
      assert.equal(submitBtn.textContent, "🚀 Submit Bug to GitHub");
      assert.equal(statusEl.dataset.tone, "success");
      assert.match(statusEl.innerHTML, /Submitted as Issue #77/);
      assert.match(
        statusEl.innerHTML,
        /href="https:\/\/github\.com\/xchampox\/trench-box\/issues\/77"/
      );
      assert.match(statusEl.innerHTML, /Open on GitHub ↗/);
      assert.equal(titleInput.value, "");
      assert.equal(notesInput.value, "");
      assert.equal(reporterInput.value, "Zan#1234");
      assert.equal(topBar.isBugReportOpen(), true);

      // Mocked network failure -> preserves typed title & notes + shows error + fallback cue
      titleInput.value = "Offline report title";
      notesInput.value = "Important steps that must NOT be lost on error.";
      nextMockFn = async () => ({
        ok: false,
        error: "Could not reach bug relay (offline).",
      });
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 0));

      assert.equal(submitCalls, 2);
      assert.equal(statusEl.dataset.tone, "error");
      assert.match(statusEl.textContent, /Could not reach bug relay/);
      assert.match(statusEl.textContent, /Copy JSON/);
      assert.match(statusEl.textContent, /Download \.json/);
      assert.equal(titleInput.value, "Offline report title");
      assert.equal(
        notesInput.value,
        "Important steps that must NOT be lost on error."
      );
      assert.equal(topBar.isBugReportOpen(), true);
    } finally {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
      if (prevWin === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWin;
      }
    }

    // 3B. Static scan: 0 github_pat_ / ghp_ tokens anywhere in src/ or workers/
    const walkFiles = (dir: string, acc: string[] = []): string[] => {
      if (!fs.existsSync(dir)) return acc;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".wrangler") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, acc);
        else acc.push(full);
      }
      return acc;
    };
    const tokenRe = /\b(?:github_pat_|ghp_)[A-Za-z0-9_]+/;
    for (const rootDir of [
      path.join(REPO_ROOT, "src"),
      path.join(REPO_ROOT, "workers"),
    ]) {
      for (const file of walkFiles(rootDir)) {
        const text = fs.readFileSync(file, "utf8");
        assert.equal(
          tokenRe.test(text),
          false,
          `Found embedded GitHub token pattern in ${path.relative(REPO_ROOT, file)}`
        );
      }
    }

    // 3C. Static scan: 0 unseeded Math.random() in procedural mapgen / prefab modules
    const mapgenFiles = [
      "src/rulesets/v1_0/mapGen.ts",
      "src/rulesets/v1_0/terrainPrefabs.ts",
      "src/rulesets/v1_0/mapgen/dzPopulation.ts",
      "src/rulesets/v1_0/mapgen/compoundStitcher.ts",
      "src/rulesets/v1_0/mapgen/objectiveFloorplans.ts",
      "src/rulesets/v1_0/mapgen/kitbashRuins.ts",
      "src/rulesets/v1_0/mapgen/organicVariation.ts",
      "src/rulesets/v1_0/mapgen/terrainFeatures.ts",
      "src/rulesets/v1_0/mapgen/goldenRulesAudit.ts",
      "src/rulesets/v1_0/prefabs/ruinPrefabs.ts",
      "src/rulesets/v1_0/prefabs/fortificationPrefabs.ts",
      "src/rulesets/v1_0/prefabs/scatterAndAreaPrefabs.ts",
    ];
    for (const rel of mapgenFiles) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        /\bMath\.random\s*\(/.test(content),
        false,
        `Unseeded Math.random() found in ${rel}`
      );
    }

    // 3D. Deterministic CI mapgen regression check on decimated_ruins rotational_180 seeds 702 & 7302
    for (const seed of [702, 7302]) {
      const gen = generateMap({
        board: { width: 36, height: 36 },
        archetype: "decimated_ruins",
        symmetry: "rotational_180",
        seed,
        ruleset: v1_0Ruleset,
      });
      assert.equal(
        gen.audit.passed,
        true,
        `decimated_ruins rotational_180 seed=${seed} failed audit: ${gen.audit.failures.join("; ")}`
      );
      assert.ok(
        gen.audit.southProtectedDzSlots >= 8 &&
          gen.audit.northProtectedDzSlots >= 8,
        `seed=${seed} DZ staging protection below 8 (S=${gen.audit.southProtectedDzSlots}, N=${gen.audit.northProtectedDzSlots})`
      );
      assert.ok(
        gen.terrain.some((p) => p.tags.includes("courtyard_plaza")),
        `seed=${seed} decimated_ruins rotational_180 must spawn >= 1 OPEN courtyard plaza skirt`
      );
    }
  });

  it("4. Hotfix M7E.4b: 50mm ledge falls & non-move landings never straddle -2\" sunken trench rims (headless, interactive RESOLVE_LEDGE_FALL & seed=1404)", () => {
    const assertSpatialClean = (st: MatchState, label: string): void => {
      const alive = [
        ...st.rosters.south.profiles,
        ...st.rosters.north.profiles,
      ]
        .map((p) => ({ p, u: st.units[p.id] }))
        .filter(
          (x): x is { p: typeof x.p; u: NonNullable<typeof x.u> } =>
            Boolean(x.u) && !isUnitNonBlocking(x.u, v1_0Ruleset.statusFlags)
        );
      for (const { p, u } of alive) {
        const supX = baseSupportRadiusInWorldDir(u.rot, p.base, { x: 1, y: 0 });
        const supY = baseSupportRadiusInWorldDir(u.rot, p.base, { x: 0, y: 1 });
        assert.ok(
          u.x >= supX - 0.02 &&
            u.x <= st.board.width - supX + 0.02 &&
            u.y >= supY - 0.02 &&
            u.y <= st.board.height - supY + 0.02,
          `${label}: [${p.code}] out of bounds at (${u.x}, ${u.y})`
        );
        assert.equal(
          isFootprintCleanAgainstSunkenTrenches(
            { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base },
            u.z,
            st.terrain,
            v1_0Ruleset.movement.trenchTag
          ),
          true,
          `${label}: [${p.code}] straddles sunken trench rim at (${u.x}, ${u.y}, z=${u.z})`
        );
        const effH = getEffectiveSilhouetteHeight(p, u, v1_0Ruleset.statusFlags);
        for (const piece of st.terrain) {
          if (piece.points.length < 3 || piece.tags.includes("smoke")) continue;
          const blocked =
            (piece.tags.includes(v1_0Ruleset.movement.impassableTag) &&
              doesImpassableOrBarrierBlockAtZ(
                piece,
                u.z,
                effH,
                v1_0Ruleset.movement.impassableTag
              )) ||
            (isNonStandableBarrierPiece(piece) &&
              doesImpassableOrBarrierBlockAtZ(
                piece,
                u.z,
                effH,
                v1_0Ruleset.movement.impassableTag
              ));
          if (!blocked) continue;
          assert.equal(
            areBaseAndPolygonOverlapping2D(
              { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base },
              piece.points,
              1e-3
            ),
            false,
            `${label}: [${p.code}] overlaps blocking wall/terrain "${piece.label}" at (${u.x}, ${u.y}, z=${u.z})`
          );
        }
      }
      for (let i = 0; i < alive.length; i++) {
        for (let j = i + 1; j < alive.length; j++) {
          const a = alive[i]!;
          const b = alive[j]!;
          if (Math.abs(a.u.z - b.u.z) >= 2.0) continue;
          assert.equal(
            areBasesOverlapping2D(
              { center: { x: a.u.x, y: a.u.y }, rot: a.u.rot, base: a.p.base },
              { center: { x: b.u.x, y: b.u.y }, rot: b.u.rot, base: b.p.base }
            ),
            false,
            `${label}: base overlap between [${a.p.code}] and [${b.p.code}]`
          );
        }
      }
    };

    const buildLedgeTrenchScenario = (opts: {
      trenchWidth: number;
      blockerInTrench?: boolean;
      controllers: { south: "human" | "ai"; north: "human" | "ai" };
      seed: number;
    }) => {
      const descriptor = getScenarioDescriptor("claim_no_mans_land");
      const south = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        "court_pride_800",
        "south",
        { deterministicIds: true }
      );
      const north = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        "heretic_legion_800",
        "north",
        { deterministicIds: true }
      );
      const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
      const terrain: TerrainPiece[] = [
        {
          id: "elevated_ledge_3",
          label: "Elevated Masonry Ledge (+3.0\")",
          presetId: "ruin",
          floorZ: 3.0,
          blockingZ: 3.0,
          tags: ["elevated", "climbable", "cover"],
          locked: true,
          points: [
            { x: 10, y: 10 },
            { x: 16, y: 10 },
            { x: 16, y: 16 },
            { x: 10, y: 16 },
          ],
          partRole: "floor",
        },
        {
          id: "sunken_trench_border",
          label: "Sunken Trench (-2.0\")",
          presetId: "trench",
          floorZ: -2.0,
          blockingZ: -2.0,
          tags: ["trench", "cover"],
          locked: true,
          points: [
            { x: 16, y: 10 },
            { x: 16 + opts.trenchWidth, y: 10 },
            { x: 16 + opts.trenchWidth, y: 16 },
            { x: 16, y: 16 },
          ],
          partRole: "floor",
        },
      ];
      initializeScenarioMatch(state, v1_0Ruleset, descriptor, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: descriptor.id,
          scenarioName: descriptor.name,
          seed: opts.seed,
          archetype: "decimated_ruins",
          symmetry: "rotational_180",
          controllers: opts.controllers,
        },
        terrain,
        deploymentZones: [
          {
            id: "dz_south",
            side: "south",
            label: "South DZ",
            points: [
              { x: 0, y: 0 },
              { x: 36, y: 0 },
              { x: 36, y: 6 },
              { x: 0, y: 6 },
            ],
          },
          {
            id: "dz_north",
            side: "north",
            label: "North DZ",
            points: [
              { x: 0, y: 30 },
              { x: 36, y: 30 },
              { x: 36, y: 36 },
              { x: 0, y: 36 },
            ],
          },
        ],
        scenarioMarkers: [],
        southRoster: {
          name: south.name,
          faction: south.faction,
          profiles: south.profiles,
        },
        northRoster: {
          name: north.name,
          faction: north.faction,
          profiles: north.profiles,
        },
        startInTerrainReview: false,
      });

      state.scenarioState!.phase = "activation";
      state.activeSide = "north";

      const praetor = south.profiles.find((p) => p.code === "PR")!;
      assert.equal(praetor.base.kind, "round");
      assert.equal(praetor.base.mm, 50);

      const shooter = north.profiles.find((p) =>
        (p.loadout?.equipment ?? []).some((e) => e.id === "eq_antimaterielrifle")
      )!;
      assert.ok(shooter, "Expected Heretic Legion Anti-Materiel Rifle gunner");

      // Place 50mm Praetor right on the eastern edge of the +3.0" ledge bordering the -2.0" trench
      state.units[praetor.id] = {
        x: 15.0,
        y: 13.0,
        z: 3.0,
        rot: 0,
        markers: {},
        flags: [],
      };
      // Place gunner with clean LoS on flat ground across the trench
      state.units[shooter.id] = {
        x: 24.0,
        y: 13.0,
        z: 0,
        rot: 180,
        markers: {},
        flags: [],
      };
      if (opts.blockerInTrench) {
        const blocker = south.profiles.find((p) => p.id !== praetor.id)!;
        state.units[blocker.id] = {
          x: 17.3,
          y: 13.0,
          z: -2.0,
          rot: 0,
          markers: {},
          flags: [],
        };
      }

      const amrAction = extractUnitCombatActions(
        state,
        v1_0Ruleset,
        shooter.id,
        { ignoreActivationLocks: true }
      ).find((a) => a.actionKey.startsWith("shoot:eq_antimaterielrifle"));
      assert.ok(amrAction, "Expected Anti-Materiel Rifle shoot action");

      return { state, descriptor, praetor, shooter, amrAction };
    };

    // 4A. Narrow 1.6" sunken trench (too narrow for 50mm ≈ 1.97" base), Wide 2.6" sunken trench, & Occupied Wide 2.6" trench
    for (const cfg of [
      { name: "narrow-1.6in-trench", trenchWidth: 1.6, blockerInTrench: false, expectZ: 0 },
      { name: "wide-2.6in-trench", trenchWidth: 2.6, blockerInTrench: false, expectZ: -2 },
      { name: "wide-2.6in-trench-occupied", trenchWidth: 2.6, blockerInTrench: true, expectZ: -2 },
    ]) {
      // 4A-1: Headless `declare_attack` / bot auto-resolved ledge fall
      let sawHeadlessFall = false;
      for (let seedOffset = 0; seedOffset < 80; seedOffset++) {
        const { state, descriptor, praetor, shooter, amrAction } =
          buildLedgeTrenchScenario({
            trenchWidth: cfg.trenchWidth,
            blockerInTrench: cfg.blockerInTrench,
            controllers: { south: "ai", north: "ai" },
            seed: 4400 + seedOffset,
          });
        const started = applyMatchAction(
          state,
          { type: "start_activation", side: "north", unitId: shooter.id },
          v1_0Ruleset,
          descriptor
        );
        assert.equal(started.ok, true);
        const atk = applyMatchAction(
          started.state,
          {
            type: "declare_attack",
            side: "north",
            unitId: shooter.id,
            actionKey: amrAction.actionKey,
            targetUnitId: praetor.id,
            toggles: {},
          },
          v1_0Ruleset,
          descriptor
        );
        assert.equal(atk.ok, true, atk.ok ? "" : atk.reason);
        assertSpatialClean(atk.state, `headless-${cfg.name}-seed${4400 + seedOffset}`);

        const prAfter = atk.state.units[praetor.id]!;
        if (
          prAfter.z < 2.9 &&
          !isUnitNonBlocking(prAfter, v1_0Ruleset.statusFlags)
        ) {
          sawHeadlessFall = true;
          assert.equal(
            prAfter.z,
            cfg.expectZ,
            `headless-${cfg.name}: expected 50mm Praetor to land at z=${cfg.expectZ}, got z=${prAfter.z} at (${prAfter.x}, ${prAfter.y})`
          );
          break;
        }
      }
      assert.equal(
        sawHeadlessFall,
        true,
        `Expected deterministic headless ledge fall on ${cfg.name}`
      );

      // 4A-2: Interactive `RESOLVE_LEDGE_FALL` (Step 2B) with manual failed 2D6 = [1, 1]
      const { state, descriptor, praetor, shooter, amrAction } =
        buildLedgeTrenchScenario({
          trenchWidth: cfg.trenchWidth,
          blockerInTrench: cfg.blockerInTrench,
          controllers: { south: "human", north: "human" },
          seed: 5501,
        });
      const started = applyMatchAction(
        state,
        { type: "start_activation", side: "north", unitId: shooter.id },
        v1_0Ruleset,
        descriptor
      );
      assert.equal(started.ok, true);

      let curState = started.state;
      const step1 = startMultiStepCombatSubAttack({
        state: curState,
        ruleset: v1_0Ruleset,
        attackerId: shooter.id,
        action: amrAction,
        targetUnitId: praetor.id,
        manualActionDice: [6, 6],
        manualInjuryDice: [4, 4], // Exact 8 -> Taken Down (standing -> Down triggers combat_ledge_fall)
      });
      assert.equal(step1.ok, true, step1.reason);
      curState = step1.state;
      if (step1.stage === "combat_pre_injury") {
        const step2 = resolveMultiStepCombatPreInjury({
          state: curState,
          ruleset: v1_0Ruleset,
          manualInjuryDice: [4, 4],
        });
        assert.equal(step2.ok, true, step2.reason);
        curState = step2.state;
      }
      assert.equal(
        curState.pendingReaction?.kind,
        "combat_ledge_fall",
        `interactive-${cfg.name}: expected pending combat_ledge_fall reaction`
      );

      const lfRes = applyMatchAction(
        curState,
        {
          type: RESOLVE_LEDGE_FALL,
          side: "south",
          reactionId: curState.pendingReaction!.id,
          manualActionDice: [1, 1], // Guaranteed fail -> falls off ledge
        },
        v1_0Ruleset,
        descriptor
      );
      assert.equal(lfRes.ok, true, lfRes.ok ? "" : lfRes.reason);
      assertSpatialClean(lfRes.state, `interactive-${cfg.name}`);

      const prLanded = lfRes.state.units[praetor.id]!;
      assert.equal(
        prLanded.z,
        cfg.expectZ,
        `interactive-${cfg.name}: expected 50mm Praetor to land at z=${cfg.expectZ}, got z=${prLanded.z} at (${prLanded.x}, ${prLanded.y})`
      );
    }

    // 4B. Deployment validator & straight-line pull/push sunken-trench rim-straddle guards
    {
      const { state, descriptor, praetor, shooter } = buildLedgeTrenchScenario({
        trenchWidth: 2.6,
        controllers: { south: "human", north: "human" },
        seed: 5502,
      });
      // Deployment validator rejects straddling a sunken trench rim inside DZ
      const depState = structuredClone(state);
      depState.units = {};
      depState.scenarioState!.phase = "deployment";
      depState.scenarioState!.deployment = {
        wave: "standard",
        nextSide: "south",
        infiltratorMode: "normal",
        infiltratorBandInches: 6,
        placedOrderUnitIds: [],
      };
      depState.terrain = [
        {
          id: "dz_sunken_trench",
          label: "DZ Sunken Trench",
          presetId: "trench",
          floorZ: -2.0,
          blockingZ: -2.0,
          tags: ["trench", "cover"],
          locked: true,
          points: [
            { x: 14, y: 1 },
            { x: 16.5, y: 1 },
            { x: 16.5, y: 5 },
            { x: 14, y: 5 },
          ],
          partRole: "floor",
        },
      ];
      const straddleDep = validateDeploymentPlacement(
        depState,
        v1_0Ruleset,
        descriptor,
        {
          unitId: praetor.id,
          x: 14.3, // 50mm radius ~0.984" straddles x=14.0 trench wall!
          y: 3.0,
          rot: 0,
          ignoreTurnOrder: true,
        }
      );
      assert.equal(
        straddleDep.ok,
        false,
        "validateDeploymentPlacement must reject 50mm base straddling a -2\" sunken trench rim"
      );

      // Straight-line pull across a narrow 1.6" sunken trench must land clean (no rim straddle)
      const pullTerrain: TerrainPiece[] = [
        {
          id: "narrow_trench_pull",
          label: "Narrow Trench (-2.0\")",
          presetId: "trench",
          floorZ: -2.0,
          blockingZ: -2.0,
          tags: ["trench", "cover"],
          locked: true,
          points: [
            { x: 16, y: 10 },
            { x: 17.6, y: 10 },
            { x: 17.6, y: 16 },
            { x: 16, y: 16 },
          ],
          partRole: "floor",
        },
      ];
      const rawPullRes = computeStraightLinePullDestination({
        board: { width: 36, height: 36 },
        terrain: pullTerrain,
        statusFlags: v1_0Ruleset.statusFlags,
        losRules: v1_0Ruleset.los,
        attackerProfile: shooter,
        attackerState: { x: 24, y: 13, z: 0, rot: 180, markers: {}, flags: [] },
        targetProfile: praetor,
        targetState: { x: 14, y: 13, z: 0, rot: 0, markers: {}, flags: [] },
        allUnits: [
          {
            profile: shooter,
            state: { x: 24, y: 13, z: 0, rot: 180, markers: {}, flags: [] },
          },
          {
            profile: praetor,
            state: { x: 14, y: 13, z: 0, rot: 0, markers: {}, flags: [] },
          },
        ],
        pullDistanceInches: 2.8, // Raw destination (16.8, 13) lands right inside narrow 1.6" trench!
      });
      const pullRes = resolveSafeStraightLineDisplacement({
        start: { x: 14, y: 13, z: 0 },
        rawDest: { x: rawPullRes.x, y: rawPullRes.y, z: rawPullRes.z },
        rot: 0,
        base: praetor.base,
        effHeight: praetor.silhouetteHeight,
        terrain: pullTerrain,
        movementRules: v1_0Ruleset.movement,
        blockers: [
          {
            id: shooter.id,
            side: shooter.side,
            center: { x: 24, y: 13 },
            rot: 180,
            base: shooter.base,
            z: 0,
            effHeight: shooter.silhouetteHeight,
          },
        ],
        board: { width: 36, height: 36 },
      });
      assert.equal(
        isFootprintCleanAgainstSunkenTrenches(
          { center: { x: pullRes.x, y: pullRes.y }, rot: 0, base: praetor.base },
          pullRes.z,
          pullTerrain,
          v1_0Ruleset.movement.trenchTag
        ),
        true,
        `computeStraightLinePullDestination straddled sunken trench rim at (${pullRes.x}, ${pullRes.y}, z=${pullRes.z})`
      );
    }

    // 4C. Targeted CI regression match: decimated_ruins / rotational_180, court_pride_800 vs heretic_legion_800, seed=1404
    const fuzz1404 = runHeadlessFuzzMatch({
      seed: 1404,
      scenarioId: "supply_raid",
      archetype: "decimated_ruins",
      symmetry: "rotational_180",
      boardSize: 36,
      southPresetId: "court_pride_800",
      northPresetId: "heretic_legion_800",
    });
    assert.equal(
      fuzz1404.ok,
      true,
      `seed=1404 decimated_ruins rotational_180 failed: ${fuzz1404.failureReason}`
    );
    assert.equal(fuzz1404.finalPhase, "game_over");
  });
});
