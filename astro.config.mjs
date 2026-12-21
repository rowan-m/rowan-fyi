// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import node from "@astrojs/node";
import remarkMath from "remark-math";
import rehypeMathjax from "rehype-mathjax";
import { unified } from "@astrojs/markdown-remark";

/**
 * Isolates `astro sync` into its own Vite cache directory so running `npm run typecheck`
 * while `astro dev` is active does not clobber the dev server's optimized dependency metadata.
 *
 * @returns {import("astro").AstroIntegration}
 */
function isolateSyncCache() {
  return {
    name: "isolate-sync-cache",
    hooks: {
      "astro:config:setup": ({ command, updateConfig }) => {
        if (command === "sync") {
          updateConfig({
            vite: {
              cacheDir: "node_modules/.vite-sync",
            },
          });
        }
      },
    },
  };
}

// https://astro.build/config
export default defineConfig({
  site: "https://rowan.fyi",
  // Canonical trailing slashes are enforced by `src/middleware.ts` (dev/SSR) and `server.mjs`
  // (production), allowing extensionless API and `/.well-known/*` endpoints without monkey-patching
  // Astro or `@astrojs/node` internals.
  trailingSlash: "ignore",
  scopedStyleStrategy: "where",
  output: "static",
  adapter: node({
    mode: "standalone",
  }),
  build: {
    format: "directory",
  },
  vite: {
    optimizeDeps: {
      include: ["lit", "lit/decorators.js", "lit/directives/unsafe-html.js", "dompurify"],
      rolldownOptions: {
        // Legacy `/made/` demos load pinned CDN modules via `<script is:inline type="importmap">`
        // or direct HTTPS module URLs; keep them external during Vite's dev dependency scan.
        external: [/^three\/addons\//, "three/nodes", /^https?:\/\//],
      },
    },
  },
  markdown: {
    processor: unified({
      remarkPlugins: [remarkMath],
      rehypePlugins: [rehypeMathjax],
    }),
  },
  integrations: [sitemap(), isolateSyncCache()],
  redirects: {
    "/posts/anamorphosis/": "/made/anamorphosis/",
    "/posts/atomatic/": "/made/atomatic/",
    "/posts/barnsley-ferns/": "/made/barnsley-ferns/",
    "/posts/bouncy-dvd-logo/": "/made/bouncy-dvd-logo/",
    "/posts/click-4-cats/": "/made/overly-particular/",
    "/posts/game-of-life/": "/made/viral-content/",
    "/posts/lorenz-attractor/": "/made/lorenz-flow/",
    "/posts/love-satan/": "/made/i-love-you-satan/",
    "/posts/many-circles/": "/made/illusion-gonna/",
    "/posts/muller-lyer-illusion/": "/made/spectacular-optical/",
    "/posts/peg-solo/": "/made/peg-solo/",
    "/posts/persistence/": "/made/persistence/",
    "/posts/rolling-circles/": "/made/rolling-circle/",
    "/posts/rotavo/": "https://rotavo-pwa.firebaseapp.com/",
    "/posts/shadowy-depths/": "/made/shadowy-depths/",
    "/posts/strange-attraction/": "/made/strange-attraction/",
    "/posts/stranger-attraction/": "/made/strangely/",
    "/posts/zine-machine/": "/made/zine-machine/",
  },
  security: {
    checkOrigin: false,
    allowedDomains: [
      {
        hostname: "rowan.fyi",
        protocol: "https",
      },
      {
        hostname: "**.run.app",
        protocol: "https",
      },
    ],
  },
});
