import { describe, expect, it } from "vitest";
import { createSiteApi, siteApiStep } from "../src/index.js";
import { memoryAdapter } from "../src/testing.js";
import { allow, body, KEY, ORIGIN, req } from "./helpers.js";

function stepRunner(api: ReturnType<typeof createSiteApi>, purged: string[], seen: string[] = []) {
  const step = siteApiStep((_env, _kit, request) => {
    seen.push(new URL(request.url).pathname);
    return api;
  });
  return (request: Request) =>
    step(
      request,
      {},
      { waitUntil() {} },
      {
        url: new URL(request.url),
        stylesheets: async () => [],
        render: async () => new Response(null, { status: 500 }),
        // site-runtime's purgeAfterWrite decides from the method and the status.
        purgeAfterWrite: (_r, _response, why) => purged.push(why),
      },
    );
}

describe("siteApiStep", () => {
  it("answers only the API and preview paths, and hands every API answer to the purge", async () => {
    const purged: string[] = [];
    const seen: string[] = [];
    const run = stepRunner(
      createSiteApi({ adapter: memoryAdapter(), key: KEY, limiter: allow }),
      purged,
      seen,
    );

    expect(await run(new Request(`${ORIGIN}/blog/a`))).toBeUndefined();
    expect(seen).toEqual([]);

    const meta = await run(req("/api/carrel/v1/meta"));
    expect(meta?.status).toBe(200);
    // An unknown preview token is the package's own 404, never the site's page.
    expect((await run(new Request(`${ORIGIN}/preview/nothing`)))?.status).toBe(404);
    expect(seen).toEqual(["/api/carrel/v1/meta", "/preview/nothing"]);
    expect(purged).toEqual(["carrel GET /api/carrel/v1/meta"]);
  });

  it("purges after a site's own route only when the route says its writes change a page", async () => {
    const purged: string[] = [];
    const route = (name: string, purges?: boolean) => ({
      method: "POST",
      pattern: new RegExp(`^/${name}$`),
      ...(purges === undefined ? {} : { purges }),
      run: async () => Response.json({ ok: true }),
    });
    const run = stepRunner(
      createSiteApi({
        adapter: memoryAdapter(),
        key: KEY,
        limiter: allow,
        routes: [route("quiet"), route("loud", true)],
      }),
      purged,
    );
    expect((await run(req("/api/carrel/v1/quiet", { method: "POST" })))?.status).toBe(200);
    expect((await run(req("/api/carrel/v1/loud", { method: "POST" })))?.status).toBe(200);
    expect(purged).toEqual(["carrel POST /api/carrel/v1/loud"]);
  });

  it("still purges for a contract write whose path a site route also names", async () => {
    const purged: string[] = [];
    const run = stepRunner(
      createSiteApi({
        adapter: memoryAdapter(),
        key: KEY,
        limiter: allow,
        routes: [
          {
            method: "POST",
            pattern: /^\/content\/[^/]+\/publish$/,
            run: async () => Response.json({ mine: true }),
          },
        ],
      }),
      purged,
    );
    const saved = (await (
      await run(
        req("/api/carrel/v1/content/shadowed/draft", {
          method: "PUT",
          ...body({
            source: "---\ntitle: A\n---\n\nText\n",
            expectedVersion: null,
            changeId: "c1",
          }),
        }),
      )
    )?.json()) as { version: string };
    const published = await run(
      req("/api/carrel/v1/content/shadowed/publish", {
        method: "POST",
        ...body({ expectedVersion: saved.version, changeId: "c2" }),
      }),
    );
    expect(((await published!.json()) as { mine?: boolean }).mine).toBeUndefined();
    expect(purged).toEqual(["carrel POST /api/carrel/v1/content/shadowed/publish"]);
  });

  it("purges for a publish and a draft over a live post, never for a draft of an item that is not live", async () => {
    const purged: string[] = [];
    const run = stepRunner(
      createSiteApi({ adapter: memoryAdapter(), key: KEY, limiter: allow }),
      purged,
    );
    const source = "---\ntitle: A\n---\n\nText\n";
    const saved = (await (
      await run(
        req("/api/carrel/v1/content/preview-links-a/draft", {
          method: "PUT",
          ...body({ source, expectedVersion: null, changeId: "c1" }),
        }),
      )
    )?.json()) as { version: string };
    expect(purged).toEqual([]);
    const published = (await (
      await run(
        req("/api/carrel/v1/content/preview-links-a/publish", {
          method: "POST",
          ...body({ expectedVersion: saved.version, changeId: "c2" }),
        }),
      )
    )?.json()) as { version: string };
    await run(
      req("/api/carrel/v1/content/preview-links-a/draft", {
        method: "PUT",
        ...body({ source: source + "More\n", expectedVersion: published.version, changeId: "c3" }),
      }),
    );
    expect(purged).toEqual([
      "carrel POST /api/carrel/v1/content/preview-links-a/publish",
      "carrel PUT /api/carrel/v1/content/preview-links-a/draft",
    ]);
  });

  it("never purges for a rendered preview or a model's suggestions, which store nothing", async () => {
    const purged: string[] = [];
    const run = stepRunner(
      createSiteApi({ adapter: memoryAdapter(), key: KEY, limiter: allow }),
      purged,
    );
    const preview = await run(
      req("/api/carrel/v1/preview", {
        method: "POST",
        ...body({ source: "---\ntitle: A\n---\n\nText\n" }),
      }),
    );
    await run(
      req("/api/carrel/v1/media/suggestions?url=https://example.com/a.png", { method: "POST" }),
    );
    expect(preview?.status).toBe(200);
    expect(purged).toEqual([]);
  });
});
