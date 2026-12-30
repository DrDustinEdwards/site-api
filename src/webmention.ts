// Sending webmentions: the hook that tells every page a post links to that it did, and tells them again when
// the post changes or leaves the site, so their copy of the mention follows. The receiving side is the mentions group.
//
// Every address it fetches comes from a stranger's page, so each one goes through the package's one outbound guard
// (./outbound.ts): http or https on the default port, never a local name or a private address, the host's DNS
// answers checked too, and every redirect checked again. Nothing here parses HTML with a DOM
// (a Worker has HTMLRewriter, Node has neither); a small tag scanner over the text finds what it needs.

import { errorMessage } from "@dustinedwards/site-runtime/log";
import { unescapeHtml } from "@dustinedwards/site-runtime/html";

import { UnfinishedHook, type PublishHook } from "./hooks.js";
import { siteApiLog } from "./log.js";
import { discard, guardedFetch, OutboundRefusal, outboundRefusal } from "./outbound.js";
import type { SiteApiStore } from "./store.js";

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 5000;
const MAX_BYTES = 1024 * 1024;
// A hook runs in waitUntil, which a Worker gives about 30 seconds: every target is sent at once, and all of them stop
// at BUDGET_MS, so the targets are always stored. A run tells at most MAX_TARGETS pages: the removed links first, then the page's first
// links. A link it did not tell is not kept; an earlier target it did not tell stays kept for the next run.
const BUDGET_MS = 20_000;
const MAX_TARGETS = 100;

type Send = { source: string; target: string };

/** A status a later try may not get: the receiver is busy or broken, not refusing. */
const passing = (status: number) => status === 429 || status >= 500;
/** The outbound guard's refusal when DNS did not answer, the only one that says nothing about the address. */
const UNCHECKED = / could not be checked/;

type Tag = { name: string; attrs: string; start: number; end: number; closing: boolean };

function* tags(html: string): Generator<Tag> {
  // A tag's attributes are read to 1,024 characters at most: an unbounded run made a page of `<a<a<a...` quadratic
  // (450 KB took 44 s), and a stranger's page is what this reads.
  const pattern = /<(\/?)([a-zA-Z][\w-]*)\b((?:[^>"'<]|"[^"]*"|'[^']*'){0,1024})>/g;
  for (let m = pattern.exec(html); m; m = pattern.exec(html)) {
    yield {
      name: m[2]!.toLowerCase(),
      attrs: m[3]!,
      start: m.index,
      end: m.index + m[0].length,
      closing: m[1] === "/",
    };
  }
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(
    attrs,
  );
  if (!m) return null;
  return unescapeHtml(m[1] ?? m[2] ?? m[3]!);
}

const words = (value: string | null) => (value ?? "").toLowerCase().split(/\s+/).filter(Boolean);

/**
 * The page without what is never read for links: comments, scripts, styles and templates. One pass with `indexOf`, never a
 * lazy regex: an opener with no closer is dropped to the end of the page (as a browser reads it), so a page of a
 * thousand unclosed openers costs one scan, not a thousand.
 */
const unread = (html: string) => {
  const lower = html.replace(/[A-Z]/g, (c) => c.toLowerCase()); // ASCII only, so every index lines up with `html`
  const opener = /<!--|<(script|style|template)\b/g;
  let out = "";
  let at = 0;
  for (let m = opener.exec(lower); m; m = opener.exec(lower)) {
    out += html.slice(at, m.index);
    const closer = m[1] ? lower.indexOf(`</${m[1]}`, m.index) : lower.indexOf("-->", m.index + 4);
    if (closer < 0) return out;
    const end = lower.indexOf(">", closer);
    at = end < 0 ? html.length : end + 1;
    opener.lastIndex = at;
  }
  return out + html.slice(at);
};

/** The inner HTML of the first element `found` picks, from its start tag to its matching close; null when none. */
function region(
  html: string,
  found: (tag: Tag) => boolean,
  from = 0,
  to = html.length,
): { start: number; end: number } | null {
  let open: Tag | null = null;
  let depth = 0;
  for (const tag of tags(html.slice(0, to))) {
    if (tag.start < from) continue;
    if (!open) {
      if (!tag.closing && found(tag)) [open, depth] = [tag, 1];
      continue;
    }
    if (tag.name !== open.name) continue;
    depth += tag.closing ? -1 : 1;
    if (depth === 0) return { start: open.end, end: tag.start };
  }
  return open ? { start: open.end, end: to } : null;
}

/**
 * The post's outbound links: every http(s) `<a href>` inside the first `.h-entry .e-content`, or else the first
 * `<article>`, or else `<main>`, resolved against the page, without fragments, in order, each once. Links on the page's
 * own origin are left out: they are the site's own. Comments, scripts and styles are never read.
 */
export function outboundLinks(html: string, pageUrl: string): string[] {
  return contentLinks(html, pageUrl) ?? [];
}

/** The same links; null when the page has none of the three content elements, which is not a page with no links. */
function contentLinks(html: string, pageUrl: string): string[] | null {
  const text = unread(html);
  const entry = region(text, (t) => words(attr(t.attrs, "class")).includes("h-entry"));
  const area =
    (entry &&
      region(
        text,
        (t) => words(attr(t.attrs, "class")).includes("e-content"),
        entry.start,
        entry.end,
      )) ??
    region(text, (t) => t.name === "article") ??
    region(text, (t) => t.name === "main");
  if (!area) return null;
  const origin = new URL(pageUrl).origin;
  const links = new Set<string>();
  for (const tag of tags(text.slice(area.start, area.end))) {
    if (tag.closing || tag.name !== "a") continue;
    const href = attr(tag.attrs, "href");
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href, pageUrl);
    } catch {
      continue;
    }
    url.hash = "";
    if ((url.protocol === "https:" || url.protocol === "http:") && url.origin !== origin)
      links.add(url.href);
  }
  return [...links];
}

/** The webmention endpoint a page names: its HTTP Link header first, then the first `<link>` or `<a>` with rel webmention. */
export function endpointOf(
  linkHeader: string | null,
  html: string,
  pageUrl: string,
): string | null {
  for (const part of (linkHeader ?? "").split(/,(?=\s*<)/)) {
    const m = /<([^>]*)>(.*)/.exec(part);
    const rel = m && /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,]+))/i.exec(m[2]!);
    if (m && rel && words(rel[1] ?? rel[2]!).includes("webmention")) return resolve(m[1]!, pageUrl);
  }
  for (const tag of tags(unread(html))) {
    if (tag.closing || (tag.name !== "link" && tag.name !== "a")) continue;
    const href = attr(tag.attrs, "href");
    if (href !== null && words(attr(tag.attrs, "rel")).includes("webmention"))
      return resolve(href, pageUrl);
  }
  return null;
}

function resolve(href: string, base: string): string | null {
  try {
    return new URL(href, base).href;
  } catch {
    return null;
  }
}

/** A GET through the outbound guard, following at most MAX_REDIRECTS, reading at most MAX_BYTES of HTML. */
async function getPage(
  doFetch: typeof fetch,
  dnsFetch: typeof fetch,
  address: string,
  userAgent: string,
  deadline: AbortSignal,
): Promise<{ url: string; link: string | null; html: string }> {
  const { response, url } = await guardedFetch(
    doFetch,
    address,
    { headers: { "user-agent": userAgent, accept: "text/html" }, signal: limit(deadline) },
    { allowHttp: true, dnsFetch, maxRedirects: MAX_REDIRECTS },
  );
  if (!response.ok) {
    await discard(response);
    throw Object.assign(new Error(`${url} answered ${response.status}`), {
      status: response.status,
    });
  }
  const isHtml = /html/i.test(response.headers.get("content-type") ?? "");
  // A body that is not read is given up, so its connection is freed.
  if (!isHtml) await discard(response);
  const html = isHtml ? await readHtmlPrefix(response) : "";
  return { url, link: response.headers.get("link"), html };
}

/** Each fetch's own timeout, cut short by the whole run's deadline. */
const limit = (deadline: AbortSignal) =>
  AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), deadline]);

/** The first MAX_BYTES of the body as text, the rest dropped (site-runtime's readText refuses a longer body instead; a long page's early links still count). */
async function readHtmlPrefix(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const kept = value.subarray(0, MAX_BYTES - total);
    total += kept.byteLength;
    text += decoder.decode(kept, { stream: true });
    if (total >= MAX_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return text + decoder.decode();
}

/** The store the hook keeps each page's sent targets in: any SiteApiStore. */
type TargetStore = Pick<SiteApiStore, "webmentionTargets" | "putWebmentionTargets">;

/**
 * The webmention hook. While the page is live (a publish, an update) it reads the page and sends a webmention to each
 * page it links to, and to each it linked to the last time (so a removed link is heard); once it is not (an unpublish,
 * a delete, a trash), to each it last linked to, since the page is gone; on a rename, the old address too, as gone. One target failing is logged and
 * never stops the rest; one that may work later (no answer, 429, 5xx) fails the hook with only the sends still owed, so the
 * store's retries send those and no other. A page that cannot be read, or a live one that has targets and comes back with no content element, fails
 * the hook, so the store's retries run it again.
 */
export function webmentionHook(options: {
  store: TargetStore;
  fetch?: typeof fetch;
  /** The fetch the outbound guard asks DNS over HTTPS with. Defaults to `fetch`. */
  dnsFetch?: typeof fetch;
  userAgent?: string;
  log?: (entry: Record<string, unknown>) => void;
}): PublishHook {
  const doFetch = options.fetch ?? fetch;
  const dnsFetch = options.dnsFetch ?? doFetch;
  const userAgent = options.userAgent ?? "site-api webmention sender";
  const log = options.log ?? siteApiLog;

  /** Sends one webmention. Answers whether it is still owed: it failed in a way a later try may not. */
  async function send(source: string, target: string, deadline: AbortSignal): Promise<boolean> {
    const say = (result: string, owed = false) => {
      log({ siteApi: "webmention", source, target, result });
      return owed;
    };
    try {
      const page = await getPage(doFetch, dnsFetch, target, userAgent, deadline);
      const endpoint = endpointOf(page.link, page.html, page.url);
      if (!endpoint) return say("no endpoint");
      // The endpoint is posted to once, never followed: checked like every address, DNS included.
      const refusal = await outboundRefusal(endpoint, {
        allowHttp: true,
        dnsFetch,
        signal: deadline,
      });
      if (refusal) return say("refused endpoint", UNCHECKED.test(refusal));
      const response = await doFetch(endpoint, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": userAgent },
        body: new URLSearchParams({ source, target }).toString(),
        signal: limit(deadline),
      });
      await discard(response);
      return response.ok
        ? say("sent")
        : say(`endpoint answered ${response.status}`, passing(response.status));
    } catch (error) {
      const { status } = error as { status?: number };
      const owed =
        error instanceof OutboundRefusal
          ? UNCHECKED.test(error.message)
          : status === undefined || passing(status);
      return say(errorMessage(error), owed);
    }
  }

  /** Sends them all at once, and answers the ones still owed. */
  async function sendAll(sends: Send[], deadline: AbortSignal): Promise<Send[]> {
    const owed = await Promise.all(sends.map((s) => send(s.source, s.target, deadline)));
    return sends.filter((_, n) => owed[n]);
  }

  async function update(
    source: string,
    gone: boolean,
    deadline: AbortSignal,
    change: string,
  ): Promise<Send[]> {
    // Read past the edge cache: a page stored there before this write's purge lands still has the old links, and the
    // cache keys on the query, so a query of this change's own is always a fresh render.
    const fresh = new URL(source);
    fresh.searchParams.set("webmention", change);
    // A 404 or 410 page is no longer live: it links to nothing.
    const page = gone
      ? null
      : await getPage(doFetch, dnsFetch, fresh.href, userAgent, deadline).catch((error) => {
          if (/ 4(04|10)$/.test(error.message)) return null;
          throw error;
        });
    const read = page ? contentLinks(page.html, source) : [];
    const before = await options.store.webmentionTargets(source);
    // A live page with no content to read (an error page answered 200, another type) has not dropped its links: told
    // as removals, every mention of the post would be taken down. The hook fails instead, so the store runs it again.
    if (read === null && before.length > 0)
      throw new Error(`${source} has no content to read its links from`);
    const links = read ?? [];
    // The removals first, up to the cap: they are owed, and behind a page of a hundred links they were never told.
    const removed = before.filter((target) => !links.includes(target)).slice(0, MAX_TARGETS);
    const told = [...links.slice(0, MAX_TARGETS - removed.length), ...removed];
    const all = new Set([...links, ...before]).size;
    if (all > MAX_TARGETS)
      log({ siteApi: "webmention", source, result: `${all} targets, ${MAX_TARGETS} told` });
    const owed = await sendAll(
      told.map((target) => ({ source, target })),
      deadline,
    );
    // What is kept is the links that were told, and each earlier target not told this time, so a removal later
    // notifies every page that was told of the link.
    await options.store.putWebmentionTargets(
      source,
      [
        ...links.filter((link) => told.includes(link)),
        ...before.filter((target) => !told.includes(target)),
      ],
      new Date().toISOString(),
    );
    return owed;
  }

  return {
    name: "webmention",
    on: ["publish", "update", "unpublish", "delete", "trash", "rename"],
    run: async (event) => {
      // Never a page that was not live: an event with no page announces nothing.
      if (!event.url) return;
      const deadline = AbortSignal.timeout(BUDGET_MS);
      const change = event.changeId ?? String(Date.now());
      // A page that is not live (after an unpublish, a delete, a trash, or a save to a draft) links to nothing now. It goes
      // before the old address: a page that cannot be read fails the whole hook, and nothing sent is forgotten.
      const owed = event.unsent
        ? await sendAll(event.unsent, deadline)
        : [
            ...(await update(event.url, event.status !== "published", deadline, change)),
            ...(event.previousUrl ? await update(event.previousUrl, true, deadline, change) : []),
          ];
      if (owed.length > 0)
        throw new UnfinishedHook(`${owed.length} webmentions not sent`, { ...event, unsent: owed });
    },
  };
}
