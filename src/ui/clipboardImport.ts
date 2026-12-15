import type { RulesetConstants } from "../engine/types";
import {
  parseTrenchCompanionWarband,
  type ParsedTrenchCompanionWarband,
} from "../importers/trenchCompanion";

export interface ClipboardWarbandImportResult {
  ok: boolean;
  warband?: ParsedTrenchCompanionWarband;
  rawJson?: string;
  statusText?: string;
  fallbackToTextarea: boolean;
  fallbackReason?: string;
}

/**
 * Attempts 1-click clipboard warband JSON import via `navigator.clipboard.readText()`.
 * - On valid Trench Companion / trench-box warband JSON: returns parsed warband + confirmation status pill text.
 * - If clipboard API is blocked/unavailable, empty, or not valid warband JSON: signals caller to reveal inline paste `<textarea>`.
 */
export async function attemptClipboardWarbandImport(
  ruleset: RulesetConstants,
  options?: {
    existingBoardCodes?: Iterable<string>;
    readClipboardText?: () => Promise<string>;
  }
): Promise<ClipboardWarbandImportResult> {
  const reader =
    options?.readClipboardText ??
    (typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.readText === "function"
      ? () => navigator.clipboard.readText()
      : null);

  if (!reader) {
    return {
      ok: false,
      fallbackToTextarea: true,
      fallbackReason:
        "Clipboard read is unavailable in this browser — paste your JSON with Ctrl+V below and click Load JSON.",
    };
  }

  let clipText = "";
  try {
    clipText = await reader();
  } catch {
    return {
      ok: false,
      fallbackToTextarea: true,
      fallbackReason:
        "Browser blocked direct clipboard read — paste your JSON with Ctrl+V below and click Load JSON.",
    };
  }

  if (!clipText || !clipText.trim()) {
    return {
      ok: false,
      fallbackToTextarea: true,
      fallbackReason:
        "Clipboard is empty — copy your warband JSON from Trench Companion or paste with Ctrl+V below.",
    };
  }

  const parsed = parseTrenchCompanionWarband(
    clipText,
    ruleset,
    options?.existingBoardCodes
  );
  if (!parsed.ok) {
    return {
      ok: false,
      rawJson: clipText,
      fallbackToTextarea: true,
      fallbackReason: parsed.error,
    };
  }

  const wb = parsed.warband;
  const modelWord = wb.models.length === 1 ? "model" : "models";
  return {
    ok: true,
    warband: wb,
    rawJson: clipText,
    statusText: `Loaded "${wb.warbandName}" • ${wb.models.length} ${modelWord}`,
    fallbackToTextarea: false,
  };
}
