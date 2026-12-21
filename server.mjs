// @ts-check
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateTrailingSlashRequest } from "./src/utils/trailing-slash.ts";

/**
 * Wraps the `@astrojs/node` standalone handler with canonical trailing-slash
 * normalization that exempts extensionless API and `/.well-known/*` endpoints.
 *
 * @param {(req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>} astroHandler
 * @returns {(req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>}
 */
export function createServerHandler(astroHandler) {
  return (req, res) => {
    const decision = evaluateTrailingSlashRequest(req.url ?? "/", req.method ?? "GET");

    if (decision.action === "bad-request") {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    if (decision.action === "redirect") {
      res.writeHead(decision.status, { Location: decision.location });
      res.end();
      return;
    }

    return astroHandler(req, res);
  };
}

/**
 * Loads the built Astro standalone handler without triggering its built-in server autostart.
 *
 * @returns {Promise<(req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>>}
 */
export async function loadAstroHandler() {
  process.env.ASTRO_NODE_AUTOSTART = "disabled";
  const entryUrl = new URL("./dist/server/entry.mjs", import.meta.url).href;
  const { handler } =
    /** @type {{ handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void> }} */ (
      await import(entryUrl)
    );
  return createServerHandler(handler);
}

/**
 * Starts the HTTP server on `HOST`/`PORT` (defaults: `0.0.0.0:8080`).
 *
 * @param {{ host?: string; port?: number }} [options]
 * @returns {Promise<{ server: http.Server; port: number; close: () => Promise<void> }>}
 */
export async function startServer(options = {}) {
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const port = options.port ?? (process.env.PORT ? Number(process.env.PORT) : 8080);
  const requestHandler = await loadAstroHandler();
  const server = http.createServer(requestHandler);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(undefined));
  });

  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : port;

  return {
    server,
    port: boundPort,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve(undefined)));
      }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer()
    .then(({ port }) => {
      const host = process.env.HOST ?? "0.0.0.0";
      console.log(`Server listening on http://${host}:${port}`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
