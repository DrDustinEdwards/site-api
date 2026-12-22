// A site's own routes under the prefix (`routes`): the same guard, after the contract's routes, safe to retry.

import { describe, expect, it } from "vitest";
import { createSiteApi, NotFoundError, RefusedError, type SiteRoute } from "../src/index.js";
import { d1SiteApiStore, SITE_API_STORE_SQL } from "../src/store.js";
import { memoryAdapter } from "../src/testing.js";
import { d1 } from "./d1.js";
import { KEY, allow, body, req } from "./helpers.js";

function mounted(extra: Partial<SiteRoute> = {}) {
  const ran: string[] = [];
  const routes: SiteRoute[] = [
    {
      method: "POST",
      pattern: /^\/books\/([^/]+)\/chapters$/,
      run: async (m, _url, request) => {
        const sent = (await request.json()) as { title: string };
        if (sent.title === "missing") throw new NotFoundError("No such book.");
        if (sent.title === "refused") throw new RefusedError("That chapter is in use.");
        ran.push(`${m[1]}:${sent.title}`);
        return Response.json({ book: m[1], title: sent.title, n: ran.length });
      },
      ...extra,
    },
    { method: "GET", pattern: /^\/meta$/, run: async () => Response.json({ mine: true }) },
  ];
  const api = createSiteApi({
    adapter: memoryAdapter(),
    key: KEY,
    limiter: allow,
    log: () => {},
    store: d1SiteApiStore(d1(SITE_API_STORE_SQL)),
    routes,
  });
  const send = async (path: string, init: Parameters<typeof req>[1] = {}) => {
    const response = await api.handle(req(`/api/carrel/v1${path}`, init));
    return {
      status: response.status,
      replayed: response.headers.get("idempotent-replayed"),
      body: (await response.json()) as Record<string, unknown>,
    };
  };
  return { ran, send };
}

describe("a site's own routes", () => {
  it("run behind the key, and a caller without it cannot tell them from an unknown route", async () => {
    const { ran, send } = mounted();
    const post = { method: "POST", ...body({ title: "One" }) };
    expect((await send("/books/b1/chapters", { ...post, key: null })).status).toBe(401);
    expect((await send("/books/b1/chapters", { ...post, key: "wrong".repeat(10) })).status).toBe(
      401,
    );
    expect(ran).toEqual([]);
    expect(await send("/books/b1/chapters", post)).toMatchObject({
      status: 200,
      body: { book: "b1", title: "One" },
    });
    expect((await send("/books/b1/chapters", { method: "GET" })).status).toBe(405);
  });

  it("add a path and never replace one of the contract's", async () => {
    const { send } = mounted();
    const meta = await send("/meta");
    expect(meta.body.mine).toBeUndefined();
    expect(meta.body.packageVersion).toBeTypeOf("string");
  });

  it("answer what they throw as a contract route does, and refuse a query they did not ask for", async () => {
    const { send } = mounted();
    const post = (title: string) => ({ method: "POST", ...body({ title }) });
    expect(await send("/books/b1/chapters", post("missing"))).toMatchObject({
      status: 404,
      body: { error: "not-found", message: "No such book." },
    });
    expect(await send("/books/b1/chapters", post("refused"))).toMatchObject({
      status: 422,
      body: { error: "refused", message: "That chapter is in use." },
    });
    expect((await send("/books/b1/chapters?x=1", post("One"))).body.error).toBe("unknown-field");
  });

  it("run once under a change id however often the write is sent, and take no body past their cap", async () => {
    const { ran, send } = mounted({ query: true, maxBodyBytes: 200 });
    const post = { method: "POST", ...body({ title: "One" }) };
    const first = await send("/books/b1/chapters?changeId=c1", post);
    const again = await send("/books/b1/chapters?changeId=c1", post);
    expect(again).toEqual({ ...first, replayed: "true" });
    expect(ran).toEqual(["b1:One"]);
    const other = await send("/books/b1/chapters?changeId=c1", {
      method: "POST",
      ...body({ title: "Two" }),
    });
    expect(other.status).toBe(422);
    const large = await send("/books/b1/chapters?changeId=c2", {
      method: "POST",
      ...body({ title: "x".repeat(400) }),
    });
    expect(large.status).toBe(413);
    expect(ran).toEqual(["b1:One"]);
  });
});
