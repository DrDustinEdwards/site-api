// Safe retries by change id, on a site that gives the package its D1 store.

import { describe, expect, it } from "vitest";
import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { createSiteApi } from "../src/index.js";
import { UnfinishedHook } from "../src/hooks.js";
import { d1SiteApiStore, SITE_API_STORE_SQL } from "../src/store.js";
import { memoryAdapter } from "../src/testing.js";
import { d1 } from "./d1.js";
import { KEY, allow, body, png, req } from "./helpers.js";

function replaying() {
  const adapter = memoryAdapter();
  const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
  const api = createSiteApi({ adapter, key: KEY, limiter: allow, log: () => {}, store });
  const send = async (path: string, init: RequestInit) => {
    const response = await api.handle(req(`/api/carrel/v1${path}`, init));
    return {
      status: response.status,
      replayed: response.headers.get("idempotent-replayed"),
      body: await response.json(),
    };
  };
  return { adapter, store, api, send };
}

describe("replay", () => {
  it("answers a retry with the first answer and runs the write once, refuses the id on another request, and frees it after a failure", async () => {
    const { adapter, api, send } = replaying();
    expect((await (await api.handle(req("/api/carrel/v1/meta"))).json()).capabilities.replay).toBe(
      true,
    );

    const save = body({ source: "# A\n", expectedVersion: null, changeId: "c1" });
    const first = await send("/content/a/draft", { method: "PUT", ...save });
    const again = await send("/content/a/draft", { method: "PUT", ...save });
    expect(first.status).toBe(200);
    expect(again).toEqual({ ...first, replayed: "true" });
    expect(adapter.store.get("a")!.history).toHaveLength(1);

    const other = await send("/content/a/draft", {
      method: "PUT",
      ...body({ source: "# B\n", expectedVersion: null, changeId: "c1" }),
    });
    expect(other.status).toBe(422);
    expect(other.body.message).toBe("This change id was already used for a different request.");

    // A refusal is kept too: the stale write answers the same 409 however often it is sent.
    const stale = body({ source: "# A2\n", expectedVersion: "old", changeId: "c2" });
    const conflict = await send("/content/a/draft", { method: "PUT", ...stale });
    expect(conflict.status).toBe(409);
    expect(await send("/content/a/draft", { method: "PUT", ...stale })).toEqual({
      ...conflict,
      replayed: "true",
    });

    // A 404 frees the id, so the same id can run again once the item exists.
    expect(
      (await send("/content/b?expectedVersion=v1&changeId=c3", { method: "DELETE" })).status,
    ).toBe(404);
    expect(
      (
        await send("/content/b/draft", {
          method: "PUT",
          ...body({ source: "# B\n", expectedVersion: null, changeId: "c3" }),
        })
      ).status,
    ).toBe(200);

    // An upload hashes its bytes: the same file under the same id is stored once.
    const upload = () => ({
      method: "POST",
      body: new Blob([png(2, 2) as Uint8Array<ArrayBuffer>]),
      headers: { "content-type": "image/png" },
    });
    const up = await send("/media?filename=a.png&alt=A%20test%20picture&changeId=c4", upload());
    expect(up.status).toBe(201);
    expect(
      (await send("/media?filename=a.png&alt=A%20test%20picture&changeId=c4", upload())).replayed,
    ).toBe("true");
    expect(adapter.mediaStore.size).toBe(1);
  });

  it("answers in-progress while the first is running, lets a retry take over a claim left by a dead request, and prunes old answers", async () => {
    const { adapter, store, api, send } = replaying();
    const save = body({ source: "# A\n", expectedVersion: null, changeId: "c1" });
    const claim = async (at: Date) => {
      // The claim exactly as the handler makes it: the route, and the hash of the query and the body.
      const requestHash = await sha256Hex(`\n${save.body as string}`);
      return store.claimWrite("c1", {
        route: "PUT /content/a/draft",
        requestHash,
        at: at.toISOString(),
        staleBefore: new Date(0).toISOString(),
      });
    };

    expect(await claim(new Date())).toBeNull();
    const running = await send("/content/a/draft", { method: "PUT", ...save });
    expect(running.status).toBe(409);
    expect(running.body.error).toBe("in-progress");
    expect(adapter.store.has("a")).toBe(false);

    await store.pruneWrites(new Date(Date.now() + 1000).toISOString());
    expect(await claim(new Date(Date.now() - 10 * 60 * 1000))).toBeNull();
    expect((await send("/content/a/draft", { method: "PUT", ...save })).status).toBe(200);

    await api.runMaintenance({ now: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000) });
    // Pruned, so the write runs again and meets the draft the first one made: a version conflict, not a claim still held.
    const pruned = await send("/content/a/draft", { method: "PUT", ...save });
    expect(pruned.status).toBe(409);
    expect(pruned.body.error).toBe("version-conflict");
  });

  it("lets only the claim that holds the row finish or release it, so a slow first write cannot overwrite the retry", async () => {
    const { store } = replaying();
    const claim = (at: string, staleBefore: string) =>
      store.claimWrite("c1", { route: "PUT /content/a/draft", requestHash: "h", at, staleBefore });
    const first = "2026-01-01T00:00:00.000Z";
    const retry = "2026-01-01T00:05:00.000Z";
    expect(await claim(first, "2025-12-31T00:00:00.000Z")).toBeNull();
    expect(await claim(retry, "2026-01-01T00:03:00.000Z")).toBeNull();
    await store.finishWrite("c1", first, { status: 200, response: "first" });
    await store.releaseWrite("c1", first);
    expect(await claim(retry, "2025-12-31T00:00:00.000Z")).toMatchObject({ state: "running" });
    await store.finishWrite("c1", retry, { status: 200, response: "retry" });
    expect(await claim(retry, "2025-12-31T00:00:00.000Z")).toMatchObject({
      state: "done",
      response: "retry",
    });
  });
});

describe("hook retries", () => {
  it("drops a retry whose stored event cannot be read, and still retries the rows behind it", async () => {
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    const ran: string[] = [];
    const logs: Record<string, unknown>[] = [];
    const api = createSiteApi({
      adapter: memoryAdapter(),
      key: KEY,
      limiter: allow,
      log: (line) => void logs.push(line),
      store,
      hooks: [{ name: "all", run: (event) => void ran.push(event.action) }],
    });
    const due = { attempts: 1, nextAt: "2020-01-01T00:00:00.000Z", lastError: "x" };
    await store.putHookRetry({ id: "a-bad", hook: "all", event: "{not json", ...due });
    await store.putHookRetry({ id: "0-bad", hook: "site-api:change", event: "{not json", ...due });
    await store.putHookRetry({
      id: "b-good",
      hook: "all",
      event: JSON.stringify({
        action: "update",
        id: "p",
        path: "/p",
        url: "https://x.test/p",
        changeId: "c1",
      }),
      ...due,
    });

    expect((await api.runMaintenance({ now: new Date() })).retried).toBe(2);
    expect(ran).toEqual(["update"]);
    expect(await store.hookRuns("c1")).toMatchObject([{ hook: "all", ok: true }]);
    expect(logs.filter((l) => l.error === "unreadable event").map((l) => l.siteApi)).toEqual([
      "change-gave-up",
      "hook-gave-up",
    ]);
    expect(await store.dueHookRetries("2999-01-01T00:00:00.000Z", 10)).toEqual([]);
  });

  it("keeps what an unfinished hook left, so each retry runs only that", async () => {
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    const seen: unknown[] = [];
    const api = createSiteApi({
      adapter: memoryAdapter(),
      key: KEY,
      limiter: allow,
      log: () => {},
      store,
      hooks: [
        {
          name: "parts",
          run: (event) => {
            seen.push(event.unsent);
            const unsent = event.unsent?.slice(1) ?? [
              { source: "s", target: "1" },
              { source: "s", target: "2" },
            ];
            if (unsent.length > 0) throw new UnfinishedHook("not done", { ...event, unsent });
          },
        },
      ],
    });
    const event = { action: "update", id: "p", path: "/p", url: "https://x.test/p", changeId: "c" };
    await store.putHookRetry({
      id: "r",
      hook: "parts",
      event: JSON.stringify(event),
      attempts: 0,
      nextAt: "2020-01-01T00:00:00.000Z",
      lastError: "x",
    });
    for (const day of [1, 2, 3, 4])
      await api.runMaintenance({ now: new Date(Date.UTC(2027, 0, day)) });
    expect(seen).toEqual([
      undefined,
      [
        { source: "s", target: "1" },
        { source: "s", target: "2" },
      ],
      [{ source: "s", target: "2" }],
    ]);
    expect(await store.dueHookRetries("2999-01-01T00:00:00.000Z", 10)).toEqual([]);
  });

  it("keeps the newer event when a row is put again, so a change marked hooks-kept does not run its hooks twice", async () => {
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    const row = { id: "r", hook: "site-api:change", nextAt: "2020-01-01T00:00:00.000Z" };
    await store.putHookRetry({ ...row, event: '{"id":"p"}', attempts: 0, lastError: "x" });
    await store.putHookRetry({
      ...row,
      event: '{"id":"p","hooksKept":true}',
      attempts: 1,
      lastError: "y",
    });
    expect(await store.dueHookRetries("2999-01-01T00:00:00.000Z", 10)).toMatchObject([
      { event: '{"id":"p","hooksKept":true}', attempts: 1, lastError: "y" },
    ]);
  });

  it("keeps a delete's row for another try when the store cannot be read, and never marks a standing page gone", async () => {
    const adapter = memoryAdapter();
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    const logs: Record<string, unknown>[] = [];
    const api = createSiteApi({
      adapter,
      key: KEY,
      limiter: allow,
      log: (l) => void logs.push(l),
      store,
    });
    const get = adapter.content.get.bind(adapter.content);
    let down = true;
    adapter.content.get = async (id) => {
      if (down) throw new Error("store down");
      return get(id);
    };
    await store.putHookRetry({
      id: "change-1",
      hook: "site-api:change",
      event: JSON.stringify({
        id: "p",
        action: "delete",
        changeId: "c9",
        before: { path: "/p", status: "published", version: "v1" },
      }),
      attempts: 0,
      nextAt: "2020-01-01T00:00:00.000Z",
      lastError: "x",
    });
    await api.runMaintenance({ now: new Date() });
    // Still queued, one try later; nothing was dropped as "the delete never ran" and no path was marked gone.
    const left = await store.dueHookRetries("2999-01-01T00:00:00.000Z", 10);
    expect(left).toMatchObject([
      { id: "change-1", attempts: 1, lastError: expect.stringContaining("store down") },
    ]);
    expect(await store.isGone("/p")).toBe(false);
    down = false;
  });

  it("refuses a delete when the item cannot be read first, instead of skipping its tombstone", async () => {
    const adapter = memoryAdapter();
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    const api = createSiteApi({ adapter, key: KEY, limiter: allow, log: () => {}, store });
    adapter.content.get = async () => {
      throw new Error("store down");
    };
    const res = await api.handle(req("/api/carrel/v1/content/p", { method: "DELETE" }));
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});

describe("the claim's body cap is by route", () => {
  it("holds no more than a JSON body's limit for a write that is not an upload, whatever the media limit", async () => {
    // A site with a 20 MB media limit: a write that is not an upload still holds no more than 4 MB.
    const api = createSiteApi({
      adapter: memoryAdapter({ media: { maxBytes: 20_000_000, types: ["image/png"] } }),
      key: KEY,
      limiter: allow,
      log: () => {},
      store: d1SiteApiStore(d1(SITE_API_STORE_SQL)),
    });
    const chunk = new TextEncoder().encode("x".repeat(1_000_000));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ === 15) return controller.close();
        controller.enqueue(chunk);
      },
    });
    const response = await api.handle(
      req("/api/carrel/v1/content/a/draft", {
        method: "PUT",
        body: stream,
        headers: { "content-type": "image/png" },
        duplex: "half",
      } as RequestInit),
    );
    expect(await response.clone().json()).toMatchObject({ error: "too-large" });
    expect(response.status).toBe(413);
    expect(sent, "read to the JSON limit (4 MB), not the media limit").toBeLessThan(8);
    expect(sent).toBeGreaterThan(3);
  });
});
