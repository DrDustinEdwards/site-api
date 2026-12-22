import type { SiteAdapter } from "../adapter.js";
import type { PublishHook } from "../hooks.js";
import type { SiteApiStore } from "../store.js";
import type { SiteRoute } from "./http.js";

/** The site's RateLimiter Durable Object namespace (site-runtime ./rate-limit/durable-object), which counts exactly. */
export interface RateLimiter {
  idFromName(name: string): unknown;
  get(id: unknown): {
    hit(rules: { limit: number; windowSeconds: number }[]): Promise<{
      ok: boolean;
      used: number;
      limit: number;
      retryAfterSeconds: number;
      window: number;
    }>;
  };
}

/**
 * The secrets a site holds for the API, for its Env: `CARREL_SITE_KEY`, set with `wrangler secret put
 * CARREL_SITE_KEY` and passed to `createSiteApi` as `key`.
 */
export interface SiteApiSecrets {
  CARREL_SITE_KEY: string;
}

export interface SiteApiConfig {
  adapter: SiteAdapter;
  /** The site's Carrel key, from its secrets. Shorter than 32 characters refuses every request. */
  key: string | undefined;
  limiter: RateLimiter;
  /** Where refusals and adapter failures are logged. Defaults to `siteApiLog`: site-runtime's scrubbed logger, a refused request named in the OWASP vocabulary. */
  log?: (entry: Record<string, unknown>) => void;
  /**
   * Run when a public page changes: a publish, an unpublish, a delete of a live item, a save or tag change to
   * a live item. The first is `indexNowHook`, over Prelum's `submitIndexNow`.
   * After a request they run under its `waitUntil` when `handle` is given one, so Carrel's answer never waits on them;
   * a hook that fails is logged, never answered, and the write stands. A hook may name the actions it hears
   * (`on`). With a `store` each change is kept before its write, and its hooks before they run, so a failed hook or
   * a Worker that stops partway leaves rows `runMaintenance` finishes (server/changes.ts, HOOK_BACKOFF_MINUTES).
   */
  hooks?: PublishHook[];
  /**
   * Where the package keeps what it needs between requests: on D1, `d1SiteApiStore(env.DB)` from
   * `@dustinedwards/site-api/store`, with `SITE_API_STORE_SQL` as a migration. With it, every write under content, media and
   * mentions is safe to retry under its change id (capabilities.replay); a preview link's create and revoke are not. Absent: nothing is kept between requests.
   */
  store?: SiteApiStore;
  /** The site's own routes under the prefix, behind the same guard (`SiteRoute`). */
  routes?: SiteRoute[];
}

/** What one `runMaintenance` pass did. */
export interface MaintenanceRun {
  /** Items deleted for good from the content trash, TRASH_DAYS after they went there. */
  emptied: number;
  /** Failed publish hooks run again, where the site has a store. */
  retried: number;
}

/** How long an item stays in the content trash before `runMaintenance` deletes it for good. */
export const TRASH_DAYS = 30;

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** How many trashed items and hook retries one pass takes at most, so a backlog drains over several passes within a Worker's limits. */
export const MAINTENANCE_BATCH_LIMIT = 50;

/** The part of a Worker's ExecutionContext the handler uses. */
export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

export interface SiteApi {
  /** True when the request's path is inside the prefix. Mount the handler only where this holds. */
  matches(request: Request): boolean;
  handle(request: Request, ctx?: WaitUntil): Promise<Response>;
  /** The site's own route this request is for (`routes`), if it is one. */
  siteRoute(request: Request): SiteRoute | undefined;
  /**
   * The site's maintenance pass: prunes the store, empties the content trash of items past TRASH_DAYS and runs failed
   * publish hooks again. Call it from the site's cron (`scheduled()`, under `ctx.waitUntil`); safe to run as often as wanted.
   */
  runMaintenance(options?: { now?: Date; limit?: number }): Promise<MaintenanceRun>;
  /** True for a GET or HEAD under PREVIEW_LINK_PATH, outside the prefix. Mount `servePreviewLink` where this holds. */
  matchesPreviewLink(request: Request): boolean;
  /**
   * Serves a shareable preview link with no key: the item's current source through the site's preview, never
   * indexed, cached or sent on as a referrer. An expired link answers 410; a revoked one and any other 404, and a
   * site with no store answers every link 404. A HEAD gets the GET's status and headers, no body. Rate limited like the API.
   */
  servePreviewLink(request: Request): Promise<Response>;
}
