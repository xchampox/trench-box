import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Lightweight zero-dependency Node ESM resolver hook so `node --test` natively
 * resolves extensionless TypeScript imports (`./geometry`, `../rulesets/v1_0`)
 * and `.json` data files without extra packages.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const candidateUrl = new URL(specifier, context.parentURL);
      const basePath = fileURLToPath(candidateUrl);

      if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
        return {
          url: pathToFileURL(basePath).href,
          shortCircuit: true,
        };
      }
      if (fs.existsSync(`${basePath}.ts`)) {
        return {
          url: pathToFileURL(`${basePath}.ts`).href,
          shortCircuit: true,
        };
      }
      const indexTs = path.join(basePath, "index.ts");
      if (fs.existsSync(indexTs)) {
        return {
          url: pathToFileURL(indexTs).href,
          shortCircuit: true,
        };
      }
    }
    return nextResolve(specifier, context);
  },

  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".css")) {
      return {
        format: "module",
        source: "export default {};",
        shortCircuit: true,
      };
    }
    if (url.startsWith("file:") && url.endsWith(".json")) {
      const jsonPath = fileURLToPath(url);
      const raw = fs.readFileSync(jsonPath, "utf8").replace(/^\uFEFF/, "");
      return {
        format: "module",
        source: `export default ${raw};`,
        shortCircuit: true,
      };
    }
    const loaded = nextLoad(url, context);
    if (
      url.startsWith("file:") &&
      url.endsWith(".ts") &&
      loaded &&
      loaded.source !== undefined
    ) {
      const text =
        typeof loaded.source === "string"
          ? loaded.source
          : Buffer.from(loaded.source).toString("utf8");
      if (text.includes("import.meta.glob")) {
        return {
          ...loaded,
          source: text.replaceAll("import.meta.glob", "(() => ({}))"),
        };
      }
    }
    return loaded;
  },
});
