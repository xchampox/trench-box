import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export function resolveViteBase(
  env: Record<string, string | undefined> = process.env
): string {
  return env.GITHUB_PAGES === "true" ? "/trench-box/" : "./";
}

export default defineConfig(() => {
  const base = resolveViteBase();

  return {
    base,
    plugins: [
      VitePWA({
        registerType: "autoUpdate",
        injectRegister: "auto",
        manifest: {
          name: "Trench Box — 2.5D Tabletop Sandbox",
          short_name: "Trench Box",
          description:
            "Client-side 2.5D Trench Crusade tabletop sandbox with rules-verified LoS, elevation, and a deterministic Sparring Bot.",
          theme_color: "#0b0f14",
          background_color: "#0b0f14",
          display: "standalone",
          icons: [
            {
              src: "icon.svg",
              sizes: "any",
              type: "image/svg+xml",
              purpose: "any",
            },
            {
              src: "maskable-icon.svg",
              sizes: "any",
              type: "image/svg+xml",
              purpose: "maskable",
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ["**/*.{js,css,html,svg,json,woff2}"],
        },
      }),
    ],
  };
});
