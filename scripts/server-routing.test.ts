import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startServer } from "../server.mjs";

const DIST_ENTRY = path.resolve("dist/server/entry.mjs");

describe.skipIf(!existsSync(DIST_ENTRY))("Production server routing integration", () => {
  let baseUrl = "";
  let closeServer: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    const started = await startServer({ host: "127.0.0.1", port: 0 });
    baseUrl = `http://127.0.0.1:${started.port}`;
    closeServer = started.close;
  });

  afterAll(async () => {
    await closeServer?.();
  });

  test("serves extensionless API and well-known endpoints without trailing-slash redirects", async () => {
    const emailVerRes = await fetch(`${baseUrl}/.well-known/email-verification`, { redirect: "manual" });
    expect(emailVerRes.status).toBe(200);
    expect(await emailVerRes.json()).toHaveProperty("issuance_endpoint");

    const webIdRes = await fetch(`${baseUrl}/.well-known/web-identity`, { redirect: "manual" });
    expect(webIdRes.status).toBe(200);
    expect(await webIdRes.json()).toHaveProperty("provider_urls");

    const stdPubRes = await fetch(`${baseUrl}/.well-known/site.standard.publication`, { redirect: "manual" });
    expect(stdPubRes.status).toBe(200);
    expect((await stdPubRes.text()).trim()).toMatch(/^at:\/\/did:plc:/);

    const accountsRes = await fetch(`${baseUrl}/made/email-provider/accounts`, {
      redirect: "manual",
      headers: { "Sec-Fetch-Dest": "email-verification" },
    });
    expect(accountsRes.status).toBe(200);
    expect(await accountsRes.json()).toEqual({ accounts: [] });

    const authAccountsRes = await fetch(`${baseUrl}/made/email-provider/accounts`, {
      redirect: "manual",
      headers: { Cookie: "__session=active", "Sec-Fetch-Dest": "email-verification" },
    });
    expect(authAccountsRes.status).toBe(200);
    expect((await authAccountsRes.json()).accounts).toHaveLength(1);

    const jwksRes = await fetch(`${baseUrl}/made/email-provider/jwks`, { redirect: "manual" });
    expect(jwksRes.status).toBe(200);
    expect(await jwksRes.json()).toHaveProperty("keys");

    const configRes = await fetch(`${baseUrl}/made/email-provider/config.json`, { redirect: "manual" });
    expect(configRes.status).toBe(200);
    expect(await configRes.json()).toHaveProperty("id_assertion_endpoint");

    const issuanceRes = await fetch(`${baseUrl}/made/email-provider/issuance`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Dest": "email-verification" },
      body: JSON.stringify({ email: "demo@rowan.fyi" }),
    });
    expect(issuanceRes.status).not.toBe(301);
    expect(issuanceRes.status).not.toBe(308);
    expect(issuanceRes.status).toBe(400);
  });

  test("redirects extensionless static and SSR page routes to trailing slashes", async () => {
    const postRes = await fetch(`${baseUrl}/posts/building-atoll?utm=test`, { redirect: "manual" });
    expect(postRes.status).toBe(301);
    expect(postRes.headers.get("location")).toBe("/posts/building-atoll/?utm=test");

    const madeRes = await fetch(`${baseUrl}/made/atoll`, { redirect: "manual" });
    expect(madeRes.status).toBe(301);
    expect(madeRes.headers.get("location")).toBe("/made/atoll/");

    const ssrPageRes = await fetch(`${baseUrl}/made/email-verification/pqc`, { redirect: "manual" });
    expect(ssrPageRes.status).toBe(301);
    expect(ssrPageRes.headers.get("location")).toBe("/made/email-verification/pqc/");

    const dupSlashRes = await fetch(`${baseUrl}/posts/building-atoll///`, { redirect: "manual" });
    expect(dupSlashRes.status).toBe(301);
    expect(dupSlashRes.headers.get("location")).toBe("/posts/building-atoll/");
  });

  test("serves canonical pages, configured redirects, and sitemap with trailing slashes", async () => {
    const postRes = await fetch(`${baseUrl}/posts/building-atoll/`, { redirect: "manual" });
    expect(postRes.status).toBe(200);
    const html = await postRes.text();
    expect(html).toContain('<link rel="canonical" href="https://rowan.fyi/posts/building-atoll/">');

    const redirectRes = await fetch(`${baseUrl}/posts/atomatic/`, { redirect: "manual" });
    expect(redirectRes.status).toBe(301);
    expect(redirectRes.headers.get("location")).toBe("/made/atomatic/");

    const sitemapRes = await fetch(`${baseUrl}/sitemap-0.xml`, { redirect: "manual" });
    expect(sitemapRes.status).toBe(200);
    const sitemap = await sitemapRes.text();
    expect(sitemap).toContain("<loc>https://rowan.fyi/posts/building-atoll/</loc>");
    expect(sitemap).toContain("<loc>https://rowan.fyi/made/atoll/</loc>");
  });
});
