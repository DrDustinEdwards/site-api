import { describe, expect, it } from "vitest";
import { createSiteApi } from "../src/index.js";
import { d1SiteApiStore, SITE_API_STORE_SQL } from "../src/store.js";
import { memoryAdapter } from "../src/testing.js";
import { d1 } from "./d1.js";
import { KEY, allow } from "./helpers.js";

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
    expect(logs.some((l) => l.siteApi === "hook-gave-up" && l.error === "unreadable event")).toBe(
      true,
    );
    expect(await store.dueHookRetries("2999-01-01T00:00:00.000Z", 10)).toEqual([]);
  });
});
