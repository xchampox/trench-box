/**
 * Trench Box — Zero-Dependency Cloudflare Worker Bug Relay
 *
 * Accepts sanitized `schemaVersion: 1` bug reports from the Trench Box client
 * and creates GitHub Issues in `xchampox/trench-box` using the encrypted
 * `GITHUB_PAT` Worker secret — zero GitHub account required for players and
 * zero secrets embedded in client code or Git.
 */

export interface BugRelayEnv {
  GITHUB_PAT?: string;
  GITHUB_REPO?: string;
  ALLOWED_ORIGINS?: string;
}

export interface BugRelayRuntimeOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  rateLimitStore?: Map<string, number[]>;
}

const DEFAULT_GITHUB_REPO = "xchampox/trench-box";
const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  "https://xchampox.github.io",
  "http://localhost:5173",
  "http://localhost:4173",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:4173",
];

const MAX_RAW_BODY_BYTES = 512_000;
const MAX_TITLE_CHARS = 200;
const MAX_BODY_CHARS = 65_000;
const TITLE_PREFIX = "[In-App Bug] ";
const RATE_LIMIT_MAX_REQUESTS = 5;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const isolateRateLimitStore = new Map<string, number[]>();

export function resetRateLimitStoreForTests(): void {
  isolateRateLimitStore.clear();
}

function buildAllowedOrigins(env: BugRelayEnv): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  if (typeof env.ALLOWED_ORIGINS === "string" && env.ALLOWED_ORIGINS.trim()) {
    for (const part of env.ALLOWED_ORIGINS.split(",")) {
      const cleaned = part.trim().replace(/\/+$/, "");
      if (cleaned) allowed.add(cleaned);
    }
  }
  return allowed;
}

function resolveCorsHeaders(
  origin: string | null,
  allowedOrigins: Set<string>
): { allowed: boolean; headers: Record<string, string> } {
  const baseHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (!origin) {
    return { allowed: true, headers: baseHeaders };
  }
  const normalized = origin.trim().replace(/\/+$/, "");
  if (allowedOrigins.has(normalized)) {
    return {
      allowed: true,
      headers: {
        ...baseHeaders,
        "Access-Control-Allow-Origin": normalized,
      },
    };
  }
  return { allowed: false, headers: { Vary: "Origin" } };
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {}
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
}

function neutralizeMentions(raw: string): string {
  return raw.replace(
    /(^|[^\w/@])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g,
    "$1@\u200B$2"
  );
}

function clampString(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function stripBugTitlePrefix(raw: string): string {
  return raw.replace(/^\[In-App Bug\]\s*/i, "").trim();
}

function checkAndRecordRateLimit(
  ipKey: string,
  nowMs: number,
  store: Map<string, number[]>
): { limited: false } | { limited: true; retryAfterSec: number } {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const recent = (store.get(ipKey) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - nowMs) / 1000)
    );
    store.set(ipKey, recent);
    return { limited: true, retryAfterSec };
  }
  recent.push(nowMs);
  store.set(ipKey, recent);

  // Opportunistic sweep if isolate memory accumulates stale IP keys
  if (store.size > 500) {
    for (const [k, list] of store.entries()) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) store.delete(k);
      else store.set(k, kept);
    }
  }
  return { limited: false };
}

function isLabelValidationError(
  status: number,
  responseBody: Record<string, unknown> | null
): boolean {
  if (status !== 422 || !responseBody) return false;
  const msg =
    typeof responseBody.message === "string"
      ? responseBody.message.toLowerCase()
      : "";
  if (msg.includes("label")) return true;
  if (Array.isArray(responseBody.errors)) {
    return responseBody.errors.some((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const obj = entry as Record<string, unknown>;
      const field = typeof obj.field === "string" ? obj.field.toLowerCase() : "";
      const code = typeof obj.code === "string" ? obj.code.toLowerCase() : "";
      const emsg =
        typeof obj.message === "string" ? obj.message.toLowerCase() : "";
      return (
        field.includes("label") ||
        emsg.includes("label") ||
        (field === "labels" && code.length > 0)
      );
    });
  }
  return false;
}

async function postGitHubIssue(
  fetchFn: typeof fetch,
  repo: string,
  pat: string,
  issuePayload: { title: string; body: string; labels?: string[] }
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
  const res = await fetchFn(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${pat}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "trench-box-bug-relay",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(issuePayload),
  });

  let data: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = null;
  }

  return { ok: res.ok, status: res.status, data };
}

export async function handleBugRelayRequest(
  request: Request,
  env: BugRelayEnv,
  options: BugRelayRuntimeOptions = {}
): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  const allowedOrigins = buildAllowedOrigins(env);
  const cors = resolveCorsHeaders(origin, allowedOrigins);

  if (request.method === "OPTIONS") {
    if (!cors.allowed) {
      return jsonResponse(403, { ok: false, error: "Origin not allowed." }, cors.headers);
    }
    return new Response(null, { status: 204, headers: cors.headers });
  }

  if (request.method === "GET" && url.pathname === "/health") {
    return jsonResponse(
      200,
      {
        ok: true,
        service: "trench-box-bug-relay",
        hasToken: Boolean(env.GITHUB_PAT && env.GITHUB_PAT.trim().length > 0),
      },
      cors.headers
    );
  }

  if (request.method !== "POST" || url.pathname !== "/report-bug") {
    return jsonResponse(
      url.pathname === "/report-bug" || url.pathname === "/health" ? 405 : 404,
      { ok: false, error: "Not found." },
      cors.headers
    );
  }

  // Strict CORS rejection for disallowed Origin headers on POST
  if (origin && !cors.allowed) {
    return jsonResponse(
      403,
      { ok: false, error: "Origin not allowed." },
      cors.headers
    );
  }

  // Enforce raw body size <= 512,000 bytes (fast-reject via Content-Length, then verify actual bytes)
  const contentLengthHeader = request.headers.get("Content-Length");
  if (contentLengthHeader) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_RAW_BODY_BYTES) {
      return jsonResponse(
        413,
        { ok: false, error: "Payload exceeds 512 KB maximum size." },
        cors.headers
      );
    }
  }

  let rawText = "";
  try {
    rawText = await request.text();
  } catch {
    return jsonResponse(
      400,
      { ok: false, error: "Could not read request body." },
      cors.headers
    );
  }

  const actualBytes = new TextEncoder().encode(rawText).byteLength;
  if (actualBytes > MAX_RAW_BODY_BYTES) {
    return jsonResponse(
      413,
      { ok: false, error: "Payload exceeds 512 KB maximum size." },
      cors.headers
    );
  }

  let parsedBody: Record<string, unknown>;
  try {
    const candidate: unknown = JSON.parse(rawText);
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      return jsonResponse(
        400,
        { ok: false, error: "Request body must be a JSON object." },
        cors.headers
      );
    }
    parsedBody = candidate as Record<string, unknown>;
  } catch {
    return jsonResponse(
      400,
      { ok: false, error: "Invalid JSON payload." },
      cors.headers
    );
  }

  // Honeypot trap
  if (
    typeof parsedBody.website === "string" &&
    parsedBody.website.trim().length > 0
  ) {
    return jsonResponse(
      400,
      { ok: false, error: "Invalid submission." },
      cors.headers
    );
  }

  // Validate schemaVersion === 1
  if (parsedBody.schemaVersion !== 1) {
    return jsonResponse(
      400,
      { ok: false, error: "Unsupported or missing schemaVersion (expected 1)." },
      cors.headers
    );
  }

  const rawTitle =
    typeof parsedBody.title === "string" ? parsedBody.title.trim() : "";
  const rawNotes =
    typeof parsedBody.notes === "string" ? parsedBody.notes.trim() : "";
  const rawReporter =
    typeof parsedBody.reporter === "string" ? parsedBody.reporter.trim() : "";
  const rawIssueBody =
    typeof parsedBody.body === "string" ? parsedBody.body : "";

  const meaningfulTitle = stripBugTitlePrefix(rawTitle);
  if (meaningfulTitle.length < 3 && rawNotes.length < 3) {
    return jsonResponse(
      400,
      {
        ok: false,
        error: "Please include a brief summary or description (at least 3 characters).",
      },
      cors.headers
    );
  }

  // Per-IP isolate rate limit (max 5 submissions per 10 minutes)
  const ipKey = request.headers.get("CF-Connecting-IP")?.trim() || "local";
  const nowMs = options.now ? options.now() : Date.now();
  const rlStore = options.rateLimitStore ?? isolateRateLimitStore;
  const rl = checkAndRecordRateLimit(ipKey, nowMs, rlStore);
  if (rl.limited) {
    return jsonResponse(
      429,
      {
        ok: false,
        error: `Rate limit reached (max ${RATE_LIMIT_MAX_REQUESTS} reports per 10 minutes). Please retry in ${rl.retryAfterSec}s.`,
        retryAfterSec: rl.retryAfterSec,
      },
      {
        ...cors.headers,
        "Retry-After": String(rl.retryAfterSec),
      }
    );
  }

  // Server-side title & body sanitization + strict length clamping
  const titleCore = neutralizeMentions(
    (meaningfulTitle || rawNotes.split(/\r?\n/)[0] || "Player Bug Report")
      .replace(/\s+/g, " ")
      .trim()
  );
  const finalTitle = clampString(`${TITLE_PREFIX}${titleCore}`, MAX_TITLE_CHARS);

  const fallbackBody = [
    "## Reporter Notes",
    ...(rawReporter ? [`- **Reporter:** ${neutralizeMentions(rawReporter)}`] : []),
    "",
    neutralizeMentions(rawNotes || meaningfulTitle),
  ].join("\n");
  const finalBody = clampString(
    neutralizeMentions(rawIssueBody.trim() ? rawIssueBody : fallbackBody),
    MAX_BODY_CHARS
  );

  const pat = env.GITHUB_PAT?.trim() ?? "";
  if (!pat) {
    return jsonResponse(
      503,
      { ok: false, error: "Bug relay is temporarily unavailable (not configured)." },
      cors.headers
    );
  }

  const repo = env.GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO;
  if (!REPO_PATTERN.test(repo)) {
    return jsonResponse(
      500,
      { ok: false, error: "Bug relay repository configuration is invalid." },
      cors.headers
    );
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  try {
    let gh = await postGitHubIssue(fetchFn, repo, pat, {
      title: finalTitle,
      body: finalBody,
      labels: ["bug"],
    });

    // If GitHub returns 422 specifically on labels, retry once without labels.
    if (!gh.ok && isLabelValidationError(gh.status, gh.data)) {
      gh = await postGitHubIssue(fetchFn, repo, pat, {
        title: finalTitle,
        body: finalBody,
      });
    }

    if (
      gh.ok &&
      gh.data &&
      typeof gh.data.number === "number" &&
      typeof gh.data.html_url === "string"
    ) {
      return jsonResponse(
        201,
        {
          ok: true,
          issueNumber: gh.data.number,
          issueUrl: gh.data.html_url,
        },
        cors.headers
      );
    }

    const sanitizedStatus = gh.status >= 400 && gh.status < 600 ? gh.status : 502;
    return jsonResponse(
      sanitizedStatus >= 500 ? 502 : sanitizedStatus,
      {
        ok: false,
        error: `GitHub issue submission failed (HTTP ${gh.status}). Please use Copy JSON or Download .json.`,
      },
      cors.headers
    );
  } catch {
    return jsonResponse(
      502,
      {
        ok: false,
        error:
          "Failed to contact GitHub API. Please use Copy JSON or Download .json.",
      },
      cors.headers
    );
  }
}

export default {
  async fetch(request: Request, env: BugRelayEnv): Promise<Response> {
    return handleBugRelayRequest(request, env);
  },
};
