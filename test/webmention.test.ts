// Sending webmentions. The link reader, the host check and the endpoint discovery read strangers' pages, so
// each is tested on the cases that would send to the wrong place; the hook once, end to end, against fake pages.

import { describe, expect, it } from "vitest";
import { hookError, type PublishEvent } from "../src/hooks.js";
import { d1SiteApiStore, SITE_API_STORE_SQL } from "../src/store.js";
import { addressRefusal, guardedFetch, OutboundRefusal } from "../src/outbound.js";
import { endpointOf, outboundLinks, webmentionHook } from "../src/webmention.js";
import { d1 } from "./d1.js";
import { withDns } from "./helpers.js";

const PAGE = "https://site.example/blog/a";

describe("outboundLinks", () => {
  it("reads only the post's own content: the first h-entry's e-content, nested elements included, never comments or scripts", () => {
    const html = `<nav><a href="https://nav.example/">nav</a></nav>
      <div class="h-entry"><div class="p-name">T</div><div class="e-content x">
        <div><a href="https://a.example/one#frag">one</a></div>
        <!-- <a href="https://hidden.example/"> -->
        <script>"<a href='https://script.example/'>"</script>
        <a href='/own'>own</a> <a href="mailto:x@example.com">mail</a> <a href=https://b.example/two?x=1&amp;y=2>two</a>
        <a href="https://a.example/one">again</a>
      </div><a href="https://after.example/">after</a></div>`;
    expect(outboundLinks(html, PAGE)).toEqual([
      "https://a.example/one",
      "https://b.example/two?x=1&y=2",
    ]);
  });

  it("falls back to the article, then main, and to nothing", { timeout: 5000 }, () => {
    expect(
      outboundLinks(
        `<a href="https://x.example/">x</a><article><a href="https://a.example/">a</a></article>`,
        PAGE,
      ),
    ).toEqual(["https://a.example/"]);
    expect(outboundLinks(`<main><a href="https://m.example/">m</a></main>`, PAGE)).toEqual([
      "https://m.example/",
    ]);
    expect(outboundLinks(`<p><a href="https://x.example/">x</a></p>`, PAGE)).toEqual([]);
    // A stranger's page of unclosed openers is read in one pass (450 KB of "<a" took 44 s as a quadratic regex).
    // A quadratic read would not finish: the test's own timeout (5 s) is the guard, not a wall-clock assertion.
    for (const junk of ["<a".repeat(200_000), "<!--".repeat(100_000), "<SCRIPT".repeat(60_000)])
      expect(outboundLinks(`<main>${junk}`, PAGE)).toEqual([]);
    expect(
      outboundLinks(
        `<main><!-- <a href="https://c.example/"> --><SCRIPT>x</SCRIPT ><a href="https://k.example/">k</a>`,
        PAGE,
      ),
    ).toEqual(["https://k.example/"]);
  });
});

// The one outbound guard, shared by the webmention sender and the media import.
describe("the outbound guard", () => {
  it("refuses local, loopback, private and link-local hosts in every spelling, other ports, and anything but http(s)", () => {
    for (const bad of [
      "http://localhost/",
      "http://a.localhost/",
      "https://printer.local/",
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://0x7f.1/",
      "http://10.1.2.3/",
      "http://172.20.0.1/",
      "http://192.168.1.1/",
      "http://169.254.169.254/",
      "http://100.64.0.1/",
      "http://0.0.0.0/",
      "http://[::1]/",
      "http://[fe80::1]/",
      "http://[fd00::1]/",
      "http://[::ffff:127.0.0.1]/",
      "ftp://example.com/",
      "file:///etc/passwd",
      "http://intranet/",
      // IPv4 hidden in IPv6: compatible, translated, NAT64 of the metadata address, 6to4, Teredo; site-local; benchmarking.
      "http://[::7f00:1]/",
      "http://[::ffff:0:7f00:1]/",
      "http://[64:ff9b::a9fe:a9fe]/",
      "http://[2002:7f00:1::]/",
      "http://[2001::1]/",
      "http://[fec0::1]/",
      "http://198.18.0.1/",
      "http://192.0.0.1/",
      "https://example.com:8443/",
      "http://example.com:22/",
      "https://user:pw@example.com/",
    ])
      expect(addressRefusal(bad, { allowHttp: true }), bad).not.toBeNull();
    for (const good of [
      "https://example.com/",
      "http://8.8.8.8/x",
      "https://[2606:4700::1]/",
      "http://172.32.0.1/",
      "http://[64:ff9b::808:808]/",
      "http://[2002:808:808::]/",
      "https://example.com:443/",
    ]) {
      expect(addressRefusal(good, { allowHttp: true }), good).toBeNull();
    }
    // The media import takes https only.
    expect(addressRefusal("http://example.com/a.png")).not.toBeNull();
  });

  it("refuses a name that resolves to a private address, checks every redirect, and fails closed when DNS cannot answer", async () => {
    const asked: string[] = [];
    const site = (async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      if (url === "https://hop.example/")
        return new Response(null, {
          status: 302,
          headers: { location: "https://127.0.0.1.nip.io/" },
        });
      return new Response("ok");
    }) as typeof fetch;
    const fetch = withDns(site, { "127.0.0.1.nip.io": "127.0.0.1", "v6.example": "fd00::1" });
    for (const address of [
      "https://127.0.0.1.nip.io/",
      "https://v6.example/",
      "https://hop.example/",
    ]) {
      await expect(guardedFetch(fetch, address), address).rejects.toBeInstanceOf(OutboundRefusal);
    }
    // The hop to the private name was refused before it was asked.
    expect(asked).toEqual(["https://hop.example/"]);
    expect((await guardedFetch(fetch, "https://public.example/")).response.status).toBe(200);
    // The caller's own rule runs on every hop too: here a hop back onto the site itself.
    const fetched: string[] = [];
    const back = (async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return new Response(null, { status: 302, headers: { location: "https://self.example/" } });
    }) as typeof globalThis.fetch;
    const refuse = (url: string) =>
      new URL(url).host === "self.example" ? "back onto this site" : null;
    await expect(
      guardedFetch(withDns(back, {}), "https://public.example/", {}, { refuse }),
    ).rejects.toThrow("back onto this site");
    await expect(
      guardedFetch(withDns(back, {}), "https://self.example/", {}, { refuse }),
    ).rejects.toThrow("back onto this site");
    // The refused hop and the refused first address were never fetched, and a rule that answers "" still leaves the guard on.
    expect(fetched.filter((u) => !u.includes("dns-query"))).toEqual(["https://public.example/"]);
    await expect(
      guardedFetch(fetch, "https://127.0.0.1.nip.io/", {}, { refuse: () => "" }),
    ).rejects.toBeInstanceOf(OutboundRefusal);
    const down = (async () => new Response("", { status: 503 })) as typeof globalThis.fetch;
    await expect(guardedFetch(down, "https://public.example/")).rejects.toBeInstanceOf(
      OutboundRefusal,
    );
  });

  it("ends the DNS question at the caller's own deadline", async () => {
    const dnsAborted: boolean[] = [];
    const inner = withDns((async () => new Response("ok")) as typeof fetch);
    const watch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("dns-query")) dnsAborted.push(init?.signal?.aborted === true);
      return inner(input, init);
    }) as typeof fetch;
    await guardedFetch(watch, "https://public.example/", { signal: AbortSignal.abort() });
    expect(dnsAborted).toEqual([true, true]);
  });

  it("keeps the caller's credentials on a same-origin redirect and drops them on a hop to another origin", async () => {
    const seen: Array<[string, string | null, string | null]> = [];
    const site = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("dns-query")) return new Response("", { status: 503 });
      const headers = new Headers(init?.headers);
      seen.push([url, headers.get("authorization"), headers.get("accept")]);
      if (url === "https://a.example/1")
        return new Response(null, { status: 302, headers: { location: "/2" } });
      if (url === "https://a.example/2")
        return new Response(null, { status: 302, headers: { location: "https://b.example/3" } });
      return new Response("ok");
    }) as typeof fetch;
    await guardedFetch(
      withDns(site, {}),
      "https://a.example/1",
      { headers: { authorization: "Bearer secret", accept: "text/html" } },
      {},
    );
    expect(seen).toEqual([
      ["https://a.example/1", "Bearer secret", "text/html"],
      ["https://a.example/2", "Bearer secret", "text/html"],
      ["https://b.example/3", null, "text/html"],
    ]);
  });
});

describe("endpointOf", () => {
  it("takes the Link header first, then the first link or a with rel webmention in document order, resolved", () => {
    expect(
      endpointOf(
        '<https://e.example/other>; rel="other", </wm>; rel="webmention me"',
        "",
        "https://t.example/p",
      ),
    ).toBe("https://t.example/wm");
    const html = `<!-- <link rel="webmention" href="/commented"> --><script>"<link rel='webmention' href='/script'>"</script><a rel="nofollow webmention" href="/first">x</a><link rel="webmention" href="/second">`;
    expect(endpointOf(null, html, "https://t.example/p")).toBe("https://t.example/first");
    expect(endpointOf(null, `<link rel="webmention" href="">`, "https://t.example/p?q=1")).toBe(
      "https://t.example/p?q=1",
    );
    expect(endpointOf(null, "<p>none</p>", "https://t.example/p")).toBeNull();
  });
});

describe("webmentionHook", () => {
  it("sends to each link and to each removed one, follows a checked redirect, refuses a private endpoint, and on delete sends to the last set", async () => {
    let post = `<article><a href="https://a.example/1">a</a><a href="https://b.example/2">b</a></article>`;
    const sent: string[] = [];
    const pages: Record<string, () => Response> = {
      // The page is read under the change's own query, past a stale edge copy at the bare address.
      [`${PAGE}?webmention=c1`]: () =>
        new Response(post, { headers: { "content-type": "text/html" } }),
      "https://a.example/1": () =>
        new Response("", { status: 301, headers: { location: "https://a.example/moved" } }),
      "https://a.example/moved": () =>
        new Response('<link rel="webmention" href="/wm">', {
          headers: { "content-type": "text/html" },
        }),
      "https://b.example/2": () =>
        new Response("", { headers: { link: '<http://10.0.0.1/wm>; rel="webmention"' } }),
      "https://c.example/3": () =>
        new Response("", { headers: { link: '<https://c.example/wm>; rel="webmention"' } }),
    };
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        sent.push(`${url} ${new URLSearchParams(String(init.body)).get("target")}`);
        return new Response(null, { status: 202 });
      }
      return pages[url]?.() ?? new Response("", { status: 404 });
    }) as typeof globalThis.fetch;
    const logs: Array<Record<string, unknown>> = [];
    const hook = webmentionHook({
      store: d1SiteApiStore(d1(SITE_API_STORE_SQL)),
      fetch: withDns(fetch),
      log: (e) => logs.push(e),
    });
    const event = (action: "publish" | "update" | "delete", status?: "published") => ({
      action,
      id: "a",
      path: "/blog/a",
      url: PAGE,
      trigger: "request" as const,
      changeId: "c1",
      ...(status ? { status } : {}),
    });

    await hook.run(event("publish", "published"));
    expect(sent).toEqual(["https://a.example/wm https://a.example/1"]);
    expect(logs).toContainEqual(
      expect.objectContaining({ target: "https://b.example/2", result: "refused endpoint" }),
    );

    post = `<article><a href="https://c.example/3">c</a></article>`;
    await hook.run(event("update", "published"));
    expect(sent.slice(1)).toEqual([
      "https://c.example/wm https://c.example/3",
      "https://a.example/wm https://a.example/1",
    ]);

    await hook.run(event("delete"));
    expect(sent.slice(3)).toEqual(["https://c.example/wm https://c.example/3"]);
    await hook.run(event("delete"));
    expect(sent).toHaveLength(4);

    // A retry of a publish whose page was trashed since answers 404 or 410: no error, and nothing left to tell.
    await expect(
      hook.run({ ...event("publish", "published"), changeId: "c2" }),
    ).resolves.toBeUndefined();
  });

  it("keeps as a page's targets only the ones it told, past the cap of 100", async () => {
    const many = Array.from({ length: 105 }, (_, i) => `https://t${i}.example/p`);
    const post = `<article>${many.map((l) => `<a href="${l}">x</a>`).join("")}</article>`;
    const fetch = (async (input: RequestInfo | URL) =>
      String(input) === `${PAGE}?webmention=c1`
        ? new Response(post, { headers: { "content-type": "text/html" } })
        : new Response("", { status: 404 })) as typeof globalThis.fetch;
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    const hook = webmentionHook({ store, fetch: withDns(fetch), log: () => {} });
    const event = {
      action: "publish" as const,
      id: "a",
      path: "/blog/a",
      url: PAGE,
      trigger: "request" as const,
      changeId: "c1",
      status: "published" as const,
    };
    await hook.run(event);
    expect(await store.webmentionTargets(PAGE)).toEqual(many.slice(0, 100));
  });
  const published = {
    action: "publish" as const,
    id: "a",
    path: "/blog/a",
    url: PAGE,
    trigger: "request" as const,
    changeId: "c1",
    status: "published" as const,
  };
  const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });

  it("tells the removed links first, and keeps an earlier target it could not tell", async () => {
    const old = Array.from({ length: 60 }, (_, i) => `https://old${i}.example/p`);
    const next = Array.from({ length: 100 }, (_, i) => `https://new${i}.example/p`);
    let post = `<article>${next.map((l) => `<a href="${l}">x</a>`).join("")}</article>`;
    const asked: string[] = [];
    const fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === `${PAGE}?webmention=c1`) return html(post);
      asked.push(String(input));
      return new Response("", { status: 404 });
    }) as typeof globalThis.fetch;
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    await store.putWebmentionTargets(PAGE, old, "2026-01-01T00:00:00.000Z");
    const hook = webmentionHook({ store, fetch: withDns(fetch), log: () => {} });
    await hook.run(published);
    // Every page that lost its link heard, and the cap's other 40 went to the first new links.
    expect(asked.filter((a) => a.includes("old"))).toHaveLength(60);
    expect(await store.webmentionTargets(PAGE)).toEqual(next.slice(0, 40));

    // Past the cap, the removals not told stay kept for the next run.
    const many = Array.from({ length: 105 }, (_, i) => `https://gone${i}.example/p`);
    await store.putWebmentionTargets(PAGE, many, "2026-01-01T00:00:00.000Z");
    post = "<article></article>";
    await hook.run(published);
    expect(await store.webmentionTargets(PAGE)).toEqual(many.slice(100));
  });

  it("fails, telling no one, when a live page that has targets comes back with no content to read", async () => {
    let page = () => html(`<article><a href="https://a.example/1">a</a></article>`);
    const asked: string[] = [];
    const fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === `${PAGE}?webmention=c1`) return page();
      asked.push(String(input));
      return new Response("", { status: 404 });
    }) as typeof globalThis.fetch;
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    const hook = webmentionHook({ store, fetch: withDns(fetch), log: () => {} });
    await hook.run(published);
    expect(asked).toEqual(["https://a.example/1"]);
    // An error page answered 200, then another type: neither is the post without its links.
    for (const broken of [() => html("<p>Sorry.</p>"), () => new Response("{}")]) {
      page = broken;
      await expect(hook.run(published)).rejects.toThrow("no content to read its links from");
    }
    expect(asked).toHaveLength(1);
    expect(await store.webmentionTargets(PAGE)).toEqual(["https://a.example/1"]);
    // The post with its content and no link left is a removal, as before.
    page = () => html("<article>No links now.</article>");
    await hook.run(published);
    expect(asked).toHaveLength(2);
    expect(await store.webmentionTargets(PAGE)).toEqual([]);
  });

  it("sends again only to the targets that may still answer, and to a removed one", async () => {
    const store = d1SiteApiStore(d1(SITE_API_STORE_SQL));
    const status: Record<string, number> = { busy: 503, limited: 429, refuses: 400, works: 202 };
    let sent: string[] = [];
    let links = Object.keys(status);
    const hook = webmentionHook({
      store,
      log: () => {},
      fetch: withDns((async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const name = url.hostname.split(".")[0]!;
        if (init?.method === "POST") {
          sent.push(name);
          return new Response(null, { status: status[name] });
        }
        const html =
          name === "site"
            ? `<article>${links.map((n) => `<a href="https://${n}.example/">x</a>`).join("")}</article>`
            : '<link rel="webmention" href="/wm">';
        return new Response(html, { headers: { "content-type": "text/html" } });
      }) as typeof globalThis.fetch),
    });
    const left = async (event: PublishEvent) => {
      sent = [];
      let next = null as PublishEvent | null;
      const error = await hookError(hook, event, (e) => (next = e));
      expect(error === null).toBe(next === null);
      return next;
    };
    const event: PublishEvent = {
      action: "publish",
      id: "a",
      path: "/blog/a",
      url: PAGE,
      changeId: "c1",
      status: "published",
    };

    const first = await left(event);
    expect([...sent].sort()).toEqual(["busy", "limited", "refuses", "works"]);
    status.busy = 202;
    const second = await left(first!);
    expect([...sent].sort()).toEqual(["busy", "limited"]);
    status.limited = 202;
    expect(await left(second!)).toBeNull();
    expect(sent).toEqual(["limited"]);

    // A link taken out while its site is down is still owed, though the page no longer names it.
    links = ["works"];
    status.refuses = 202;
    status.busy = 500;
    const removal = await left({ ...event, action: "update", changeId: "c2" });
    expect(removal?.unsent).toEqual([{ source: PAGE, target: "https://busy.example/" }]);
    expect(await store.webmentionTargets(PAGE)).toEqual(["https://works.example/"]);
  });

  it("gives up the body of a target that is not HTML", async () => {
    let canceled = false;
    const picture = new ReadableStream({ cancel: () => void (canceled = true) });
    const fetch = (async (input: RequestInfo | URL) =>
      String(input) === `${PAGE}?webmention=c1`
        ? html(`<article><a href="https://a.example/big.png">a</a></article>`)
        : new Response(picture, {
            headers: { "content-type": "image/png" },
          })) as typeof globalThis.fetch;
    const hook = webmentionHook({
      store: d1SiteApiStore(d1(SITE_API_STORE_SQL)),
      fetch: withDns(fetch),
      log: () => {},
    });
    await hook.run(published);
    expect(canceled).toBe(true);
  });
});
