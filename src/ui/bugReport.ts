import {
  APP_VERSION_BADGE_TEXT,
  GITHUB_ISSUES_NEW_URL,
  serializeBugReportBundle,
  type BugReportBundle,
} from "../rulesets/v1_0";

export const GITHUB_ISSUE_URL_MAX_LENGTH = 6500;
const MAX_TITLE_LENGTH = 72;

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

function clampIssueTitle(raw: string, maxLen = MAX_TITLE_LENGTH): string {
  if (raw.length <= maxLen) return raw;
  return `${raw.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Formats a GitHub Issue payload with the tester note placed at the very top
 * and the raw `"schemaVersion": 1` replay JSON wrapped in a collapsible
 * `<details>` block.
 *
 * - When the full encoded GitHub URL is `<= maxUrlLength` (default `6500`),
 *   both the header and `<details>` block are embedded directly into `issueUrl`
 *   (`embeddedInUrl: true`), and `clipboardText` holds `fullMarkdown` as a backup.
 * - When the full encoded URL exceeds `maxUrlLength`, `issueUrl` includes the
 *   header plus a Ctrl+V callout (`embeddedInUrl: false`), and `clipboardText`
 *   contains **only** `detailsMarkdown` so pasting does not duplicate the header.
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
