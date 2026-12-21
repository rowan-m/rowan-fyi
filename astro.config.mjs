// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import node from "@astrojs/node";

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
    mode: "middleware",
    bodySizeLimit: 65536,
  }),
  build: {
    format: "directory",
  },
  vite: {
    optimizeDeps: {
      rolldownOptions: {
        // Legacy `/made/` demos load pinned CDN modules via `<script is:inline type="importmap">`
        // or direct HTTPS module URLs; keep them external during Vite's dev dependency scan.
        external: [/^three\/addons\//, "three/nodes", /^https?:\/\//],
      },
    },
    ssr: {
      // Bundle pure-JS Astro/adapter runtime helpers so the production Docker
      // image runs with only our 4 runtime dependencies (~9.5 MB node_modules).
      noExternal: [/^(?!@sd-jwt\/|jose$|http-message-sig$|structured-headers$|sharp$)/],
    },
  },
  integrations: [
    sitemap({
      filter: (page) => {
        const { pathname } = new URL(page);
        if (pathname === "/made/") return false;
        if (/\/adserver-[^/]+\/?$/.test(pathname)) return false;
        if (/\/(?:crosssite|embed|template)\/?$/.test(pathname)) return false;
        return true;
      },
    }),
    isolateSyncCache(),
  ],
  redirects: {
    "/made/": "/",
    "/made/user-agent-client-hints/javascript/": "/made/user-agent-client-hints/",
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
    // CSRF protection is enforced centrally in src/middleware.ts (exempting only
    // /made/email-provider/issuance for cross-site browser EVP token requests).
    checkOrigin: false,
    allowedDomains: [
      {
        hostname: "rowan.fyi",
        protocol: "https",
      },
      {
        hostname: "*.a.run.app",
        protocol: "https",
      },
      {
        hostname: "*.europe-west1.run.app",
        protocol: "https",
      },
    ],
  },
});
