import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildBugReportBundle,
  GITHUB_ISSUES_NEW_URL,
  serializeBugReportBundle,
  type BugReportBundle,
} from "../src/rulesets/v1_0";
import { EngineStore } from "../src/engine/state";
import { v1_0Ruleset } from "../src/rulesets/v1_0";
import {
  buildGitHubBugIssuePayload,
  GITHUB_ISSUE_URL_MAX_LENGTH,
} from "../src/ui/bugReport";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readCombinedStyles(): string {
  const entryPath = path.join(REPO_ROOT, "src", "style.css");
  const entry = fs.readFileSync(entryPath, "utf8");
  const parts: string[] = [entry];
  const importRe = /@import\s+["'](.+?)["']\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = importRe.exec(entry)) !== null) {
    const importedPath = path.resolve(path.dirname(entryPath), match[1]!);
    if (fs.existsSync(importedPath)) {
      parts.push(fs.readFileSync(importedPath, "utf8"));
    }
  }
  return parts.join("\n");
}

function makeSampleBundle(overrides?: Partial<BugReportBundle>): BugReportBundle {
  const store = new EngineStore(v1_0Ruleset);
  const base = buildBugReportBundle(store.getState(), "", v1_0Ruleset);
  return {
    ...base,
    seed: 707,
    turn: 2,
    phase: "main",
    ...overrides,
  };
}

function extractFencedJson(markdown: string): string {
  const m = /```json\n([\s\S]*?)\n```/.exec(markdown);
  assert.ok(m, "Expected a ```json fenced block");
  return m[1]!;
}

describe("M6E.3: Dash/Stunt Marker Labels & 1-Click GitHub Bug Report Flow", () => {
  it("1. embeds Tester Note above collapsible <details> JSON directly in issueUrl when <= 6500 chars", () => {
    const bundle = makeSampleBundle({ note: "Risky Dash panel hid marker names" });
    const payload = buildGitHubBugIssuePayload({
      bundle,
      note: "  Risky Dash   panel hid marker names  ",
    });

    assert.equal(payload.embeddedInUrl, true);
    assert.equal(payload.title, "[v0.1-alpha] Risky Dash panel hid marker names");
    assert.ok(payload.issueUrl.startsWith(GITHUB_ISSUES_NEW_URL));
    assert.ok(
      payload.issueUrl.length <= GITHUB_ISSUE_URL_MAX_LENGTH,
      `Expected URL <= ${GITHUB_ISSUE_URL_MAX_LENGTH}, got ${payload.issueUrl.length}`
    );

    const parsedUrl = new URL(payload.issueUrl);
    const body = parsedUrl.searchParams.get("body") ?? "";
    const noteIdx = body.indexOf("### Tester Note");
    const detailsIdx = body.indexOf("<details>");
    const fenceIdx = body.indexOf("```json");

    assert.ok(noteIdx === 0, "### Tester Note must be at the very top of issue body");
    assert.ok(detailsIdx > noteIdx, "<details> block must appear after Tester Note");
    assert.ok(fenceIdx > detailsIdx, "JSON fence must be inside <details>");
    assert.ok(body.includes("Risky Dash panel hid marker names"));
    assert.ok(
      body.includes(
        "**Match Snapshot:** `v0.1-alpha • Rules v1.1` • Seed `707` • `T2 main` • `0 actions` • `0 units`"
      )
    );
    assert.ok(
      body.includes("<summary>📋 Bug Replay JSON (click to expand)</summary>")
    );

    assert.equal(payload.clipboardText, payload.fullMarkdown);

    const parsedJson = JSON.parse(extractFencedJson(body)) as BugReportBundle;
    assert.equal(parsedJson.schemaVersion, 1);
    assert.equal(parsedJson.seed, 707);

    // Empty-note fallback title + placeholder prompt
    const emptyNotePayload = buildGitHubBugIssuePayload({
      bundle: makeSampleBundle({ note: "" }),
      note: "   ",
    });
    assert.equal(
      emptyNotePayload.title,
      "[v0.1-alpha] Bug Report (Seed 707, T2 main)"
    );
    assert.ok(
      emptyNotePayload.headerMarkdown.includes(
        "_(Describe what happened or felt off)_"
      )
    );

    // Long note title clamping (~72 chars)
    const longNote = "A".repeat(120);
    const longTitlePayload = buildGitHubBugIssuePayload({
      bundle,
      note: longNote,
    });
    assert.ok(longTitlePayload.title.startsWith("[v0.1-alpha] "));
    assert.ok(
      longTitlePayload.title.length <= 72,
      `Expected clamped title <= 72 chars, got ${longTitlePayload.title.length}`
    );
    assert.ok(longTitlePayload.title.endsWith("…"));
  });

  it("2. switches cleanly to detailsMarkdown-only clipboard payload without duplicating Tester Note when URL > 6500 chars", () => {
    const bundle = makeSampleBundle({ note: "Bot froze after Charge" });
    const padding = "x".repeat(7000);
    const oversizedJson = JSON.stringify({ ...bundle, pad: padding });

    const payload = buildGitHubBugIssuePayload({
      bundle,
      note: "Bot froze after Charge",
      serializedJson: oversizedJson,
    });

    assert.equal(payload.embeddedInUrl, false);
    assert.equal(payload.clipboardText, payload.detailsMarkdown);
    assert.equal(
      payload.clipboardText.includes("### Tester Note"),
      false,
      "Overflow clipboardText must contain ONLY detailsMarkdown (no duplicate header)"
    );
    assert.ok(payload.clipboardText.startsWith("<details>"));
    assert.ok(payload.clipboardText.endsWith("</details>"));

    const parsedUrl = new URL(payload.issueUrl);
    const body = parsedUrl.searchParams.get("body") ?? "";
    assert.ok(body.startsWith("### Tester Note"));
    assert.ok(
      body.includes(
        "> 📋 **Bug Replay JSON block copied to your clipboard** (snapshot exceeds GitHub URL limit) — click below this line and press **Ctrl+V**!"
      )
    );
    assert.equal(body.includes("<details>"), false);

    // Raw schemaVersion: 1 JSON preserved inside clipboard details block
    const parsedJson = JSON.parse(
      extractFencedJson(payload.clipboardText)
    ) as BugReportBundle & { pad?: string };
    assert.equal(parsedJson.schemaVersion, 1);
    assert.equal(parsedJson.pad, padding);

    // Existing raw serializer contract untouched
    const rawSerialized = serializeBugReportBundle(bundle);
    assert.equal(JSON.parse(rawSerialized).schemaVersion, 1);
  });

  it("3. UI contracts: explicit Blessing (+1D) / Blood (-1D) labels & Report Bug popover stays open on actions", () => {
    const activationBarSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src", "ui", "activationBar.ts"),
      "utf8"
    );
    assert.ok(
      activationBarSrc.includes("✦ Blessing (+1D)"),
      "Risky Dash marker row must label Blessing (+1D) explicitly"
    );
    assert.ok(
      activationBarSrc.includes("🩸 Blood (-1D)"),
      "Risky Dash marker row must label Blood (-1D) explicitly"
    );
    assert.ok(
      activationBarSrc.includes(
        'title="Spend a friendly Blessing Marker for +1D on this Risky Dash roll'
      )
    );
    assert.ok(
      activationBarSrc.includes(
        'title="Opposing player only: spend markers on the acting model for -1 DICE each'
      )
    );

    const assistToastSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src", "ui", "assistToast.ts"),
      "utf8"
    );
    assert.ok(assistToastSrc.includes("✦ Blessing (+1D)"));
    assert.ok(assistToastSrc.includes("🩸 Blood (-1D)"));

    const combatPanelDir = path.join(REPO_ROOT, "src", "ui", "combatPanel");
    const combatPanelSrc = [
      path.join(REPO_ROOT, "src", "ui", "combatPanel.ts"),
      ...fs
        .readdirSync(combatPanelDir)
        .filter((f) => f.endsWith(".ts"))
        .map((f) => path.join(combatPanelDir, f)),
    ]
      .map((p) => fs.readFileSync(p, "utf8"))
      .join("\n");
    assert.ok(combatPanelSrc.includes("✦ Blessing (+1D)"));
    assert.ok(combatPanelSrc.includes("🩸 Blood (-1D)"));

    const topBarSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src", "ui", "topBar.ts"),
      "utf8"
    );
    const copyBlock = topBarSrc.slice(
      topBarSrc.indexOf('this.bugCopyBtn.addEventListener("click"'),
      topBarSrc.indexOf('this.bugDownloadBtn.addEventListener("click"')
    );
    const downloadBlock = topBarSrc.slice(
      topBarSrc.indexOf('this.bugDownloadBtn.addEventListener("click"'),
      topBarSrc.indexOf('this.bugSubmitBtn.addEventListener("click"')
    );
    const submitBlock = topBarSrc.slice(
      topBarSrc.indexOf('this.bugSubmitBtn.addEventListener("click"'),
      topBarSrc.indexOf('window.addEventListener("resize"')
    );

    assert.ok(copyBlock.length > 0 && downloadBlock.length > 0 && submitBlock.length > 0);
    assert.equal(copyBlock.includes("closeBugReportPopover"), false);
    assert.equal(downloadBlock.includes("closeBugReportPopover"), false);
    assert.equal(submitBlock.includes("closeBugReportPopover"), false);
    assert.ok(copyBlock.includes("serializeBugReportBundle"));
    assert.ok(downloadBlock.includes("serializeBugReportBundle"));
    assert.ok(copyBlock.includes("✓ Copied JSON!"));
    assert.ok(downloadBlock.includes("✓ Downloaded!"));
    assert.ok(submitBlock.includes("handleSubmitBugReport"));
    assert.ok(topBarSrc.includes("submitBugReportToRelay"));
    assert.ok(topBarSrc.includes("Open on GitHub ↗"));

    const css = readCombinedStyles();
    const assistRowMatch = /\.assist-mod-row\s*\{([^}]*)\}/.exec(css);
    assert.ok(assistRowMatch, "Expected .assist-mod-row rule in imported CSS");
    assert.ok(
      assistRowMatch[1]!.includes("flex-wrap: wrap"),
      ".assist-mod-row must allow flex-wrap for compact 125% DPI layout"
    );
    assert.ok(css.includes(".tb-bug-status"));
  });
});
