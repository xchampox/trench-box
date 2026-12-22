import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { EngineStore } from "../src/engine/state";
import { v1_0Ruleset } from "../src/rulesets/v1_0";
import {
  isStandalonePwaDisplayMode,
  WelcomeOverlay,
} from "../src/ui/welcomeOverlay";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readUtf8(relPath: string): string {
  return fs
    .readFileSync(path.join(REPO_ROOT, relPath), "utf8")
    .replace(/^\uFEFF/, "");
}

describe("Milestone M6B.2 — Launch Readiness, PWA Config, Pages Workflow & Optics Contract", () => {
  it("1. .gitignore explicitly excludes references/, tests/fixtures/campaign/, dist/, node_modules/, and .env*", () => {
    const gitignore = readUtf8(".gitignore");
    const lines = gitignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));

    for (const required of [
      "references/",
      "tests/fixtures/campaign/",
      "dist/",
      "node_modules/",
      ".env*",
    ]) {
      assert.ok(
        lines.includes(required),
        `.gitignore must explicitly list "${required}"`
      );
    }
  });

  it("2. .github/workflows/deploy.yml wires push/main + workflow_dispatch, Pages permissions, npm ci, npm test, GITHUB_PAGES build, 404.html fallback, upload & deploy actions", () => {
    const workflowPath = path.join(
      REPO_ROOT,
      ".github",
      "workflows",
      "deploy.yml"
    );
    assert.ok(
      fs.existsSync(workflowPath),
      ".github/workflows/deploy.yml must exist"
    );
    const yml = readUtf8(".github/workflows/deploy.yml");

    assert.match(yml, /\bpush:\s*[\r\n]+\s+branches:[\s\S]*-\s*main\b/);
    assert.match(yml, /\bworkflow_dispatch:/);
    assert.match(yml, /contents:\s*read/);
    assert.match(yml, /pages:\s*write/);
    assert.match(yml, /id-token:\s*write/);
    assert.match(yml, /group:\s*["']?pages["']?/);
    assert.match(yml, /cancel-in-progress:\s*true/);
    assert.match(yml, /actions\/setup-node@v4/);
    assert.match(yml, /node-version:\s*["']?22["']?/);
    assert.match(yml, /cache:\s*["']?npm["']?/);
    assert.match(yml, /\bnpm ci\b/);
    assert.match(yml, /CI:\s*["']true["']/);
    assert.match(yml, /--test-concurrency=2/);
    assert.match(yml, /GITHUB_PAGES:\s*["']true["']/);
    assert.match(yml, /\bnpm run build\b/);
    assert.match(yml, /cp\s+dist\/index\.html\s+dist\/404\.html/);
    assert.match(yml, /actions\/upload-pages-artifact@v3/);
    assert.match(yml, /path:\s*\.\/dist/);
    assert.match(yml, /actions\/deploy-pages@v4/);
  });

  it("3. vite.config.ts switches base to /trench-box/ on GITHUB_PAGES=true (./ otherwise) and configures VitePWA with >= 4 MB Workbox cap and Sparring Bot manifest copy", async () => {
    const configPath = path.join(REPO_ROOT, "vite.config.ts");
    assert.ok(fs.existsSync(configPath), "vite.config.ts must exist");
    const src = readUtf8("vite.config.ts");

    assert.match(src, /from\s+["']vite-plugin-pwa["']/);
    assert.match(src, /VitePWA\s*\(/);
    assert.match(src, /registerType:\s*["']autoUpdate["']/);
    assert.match(src, /GITHUB_PAGES\s*===\s*["']true["']\s*\?\s*["']\/trench-box\/["']\s*:\s*["']\.\/["']/);
    assert.match(src, /display:\s*["']standalone["']/);
    assert.match(src, /theme_color:\s*["']#0b0f14["']/i);
    assert.match(src, /background_color:\s*["']#0b0f14["']/i);
    assert.match(src, /Sparring Bot/);
    assert.equal(
      /\bAI\b/.test(src),
      false,
      'vite.config.ts manifest copy must contain 0 "AI" labels (use "Sparring Bot")'
    );

    const maxBytesMatch = src.match(
      /maximumFileSizeToCacheInBytes:\s*([0-9\s*]+)/
    );
    assert.ok(
      maxBytesMatch,
      "vite.config.ts must explicitly set workbox.maximumFileSizeToCacheInBytes"
    );
    const evaluatedBytes = maxBytesMatch[1]
      .split("*")
      .map((part) => Number.parseInt(part.trim(), 10))
      .reduce((acc, n) => acc * n, 1);
    assert.ok(
      Number.isFinite(evaluatedBytes) && evaluatedBytes >= 4 * 1024 * 1024,
      `Expected maximumFileSizeToCacheInBytes >= 4 MiB, got ${evaluatedBytes}`
    );

    // Runtime check on exported base helper + package.json devDependency
    const mod = await import("../vite.config.ts");
    assert.equal(mod.resolveViteBase({ GITHUB_PAGES: "true" }), "/trench-box/");
    assert.equal(mod.resolveViteBase({ GITHUB_PAGES: "false" }), "./");
    assert.equal(mod.resolveViteBase({}), "./");

    const pkg = JSON.parse(readUtf8("package.json")) as {
      devDependencies?: Record<string, string>;
    };
    assert.ok(
      pkg.devDependencies?.["vite-plugin-pwa"],
      "package.json must declare vite-plugin-pwa in devDependencies"
    );
  });

  it("4. public/ SVG PWA icons, index.html metadata/icon links, and public-ready README.md satisfy branding & attribution contracts", () => {
    // Public SVG icons
    const iconSvg = readUtf8("public/icon.svg");
    const maskableSvg = readUtf8("public/maskable-icon.svg");
    assert.match(iconSvg, /<svg\b[^>]*viewBox="0 0 512 512"/);
    assert.match(iconSvg, /#0b0f14/i);
    assert.match(maskableSvg, /<svg\b[^>]*viewBox="0 0 512 512"/);
    assert.match(maskableSvg, /#0b0f14/i);

    // index.html icon + theme-color + clean Sparring Bot optics
    const indexHtml = readUtf8("index.html");
    assert.match(
      indexHtml,
      /<link[^>]+rel=["']icon["'][^>]+type=["']image\/svg\+xml["'][^>]+href=["']\.\/icon\.svg["']/i
    );
    assert.match(
      indexHtml,
      /<meta[^>]+name=["']theme-color["'][^>]+content=["']#0b0f14["']/i
    );
    assert.equal(
      /\b(AI opponent|AI bot|generative[\s-]AI)\b/i.test(indexHtml),
      false,
      "index.html must not contain AI opponent / AI bot / generative-AI phrasing"
    );

    // README.md launch links, Sparring Bot framing, and unofficial fan disclaimer
    const readme = readUtf8("README.md");
    assert.match(readme, /Trench Box/i);
    assert.match(readme, /v0\.1-alpha/i);
    assert.match(readme, /Rules v1\.1/i);
    assert.match(readme, /\/trench-box\/\?demo=1/);
    for (const benchId of [
      "sloth_6c",
      "new_antioch_5f",
      "heretic_5h",
      "trench_pilgrims_5g",
      "mercenaries_5i",
    ]) {
      assert.ok(
        readme.includes(`?bench=${benchId}`),
        `README.md must list Guided Mechanics Tour ?bench=${benchId}`
      );
    }
    assert.match(readme, /Sparring Bot/);
    assert.match(readme, /deterministic/i);
    assert.match(readme, /Factory Fortress/i);
    assert.match(readme, /https:\/\/trench-companion\.com\//);
    assert.match(readme, /⚠ v0\.1/);
    assert.match(readme, /⚖ Referee/);
    assert.match(readme, /npm install/);
    assert.match(readme, /npm run dev/);
    assert.match(readme, /npm test/);
    assert.match(readme, /npm run build/);
    assert.equal(
      /\b(AI opponent|AI bot|generative[\s-]AI)\b/i.test(readme),
      false,
      'README.md must contain 0 "AI opponent" / "AI bot" / generative-AI branding'
    );
  });

  it("5. WelcomeOverlay PWA install button handles standalone display mode and appinstalled cleanly without throwing in headless Node", () => {
    // Headless Node check (no window defined yet)
    assert.equal(isStandalonePwaDisplayMode(), false);

    // Minimal DOM stub for standalone + appinstalled checks
    class MiniEl {
      tagName: string;
      id = "";
      _class = "";
      disabled = false;
      title = "";
      textContent = "";
      dataset: Record<string, string> = {};
      attrs: Record<string, string> = {};
      children: MiniEl[] = [];
      classList = {
        set: new Set<string>(),
        add: (...t: string[]) => t.forEach((x) => this.classList.set.add(x)),
        remove: (...t: string[]) => t.forEach((x) => this.classList.set.delete(x)),
        toggle: (t: string, f?: boolean) => {
          const next = f === undefined ? !this.classList.set.has(t) : Boolean(f);
          if (next) this.classList.set.add(t);
          else this.classList.set.delete(t);
          return next;
        },
        contains: (t: string) => this.classList.set.has(t),
      };
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      set innerHTML(_v: string) {
        // Populate only the query targets WelcomeOverlay touches
        const card = new MiniEl("section");
        const picker = new MiniEl("div");
        picker.id = "wo-bench-picker";
        const benchBtn = new MiniEl("button");
        benchBtn.attrs["data-wo-action"] = "bench_picker";
        const installBtn = new MiniEl("button");
        installBtn.id = "wo-install-pwa";
        const installHint = new MiniEl("span");
        installHint.id = "wo-install-pwa-hint";
        this.children = [card, picker, benchBtn, installBtn, installHint];
      }
      appendChild(c: MiniEl) {
        this.children.push(c);
        return c;
      }
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      }
      addEventListener() {}
      querySelector(sel: string): MiniEl | null {
        if (sel === "#wo-bench-picker") return this.children[1] ?? null;
        if (sel === '[data-wo-action="bench_picker"]') return this.children[2] ?? null;
        if (sel === "#wo-install-pwa") return this.children[3] ?? null;
        if (sel === "#wo-install-pwa-hint") return this.children[4] ?? null;
        if (sel === ".wo-card") return this.children[0] ?? null;
        return null;
      }
      querySelectorAll(): MiniEl[] {
        return [];
      }
    }

    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    let standalone = false;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new MiniEl(tag),
    };
    (globalThis as Record<string, unknown>).window = {
      matchMedia: (q: string) => ({
        matches: q === "(display-mode: standalone)" ? standalone : false,
      }),
      navigator: {},
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const arr = listeners.get(type) ?? [];
        arr.push(fn);
        listeners.set(type, arr);
      },
    };

    try {
      const store = new EngineStore(v1_0Ruleset);
      const stage = new MiniEl("div") as unknown as HTMLElement;
      const noop = () => {};
      const overlay = new WelcomeOverlay(stage, store, {
        onLaunchInstantClash: noop,
        onOpenWarbandImport: noop,
        onOpenMatchSetup: noop,
        onLoadProvingGroundBench: noop,
        onOpenQuickStartGuide: noop,
        onDismissToSandbox: noop,
      });

      const installBtn = overlay
        .getRootElement()
        .querySelector("#wo-install-pwa") as unknown as MiniEl;
      assert.equal(overlay.isAppInstalled(), false);
      assert.equal(installBtn.classList.contains("hidden"), false);

      // Firing appinstalled hides the install button cleanly
      for (const fn of listeners.get("appinstalled") ?? []) fn({ type: "appinstalled" });
      assert.equal(overlay.isAppInstalled(), true);
      assert.equal(installBtn.classList.contains("hidden"), true);
      assert.equal(installBtn.disabled, true);

      // Booting in standalone display-mode hides the install button immediately
      standalone = true;
      assert.equal(isStandalonePwaDisplayMode(), true);
      const standaloneOverlay = new WelcomeOverlay(stage, store, {
        onLaunchInstantClash: noop,
        onOpenWarbandImport: noop,
        onOpenMatchSetup: noop,
        onLoadProvingGroundBench: noop,
        onOpenQuickStartGuide: noop,
        onDismissToSandbox: noop,
      });
      const standaloneBtn = standaloneOverlay
        .getRootElement()
        .querySelector("#wo-install-pwa") as unknown as MiniEl;
      assert.equal(standaloneOverlay.isAppInstalled(), true);
      assert.equal(standaloneBtn.classList.contains("hidden"), true);
    } finally {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    }
  });
});
