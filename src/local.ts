// A site's own admin, talking to its own adapter in process: localClient(adapter) is createSiteClient with each request
// handed straight to createSiteApi's handler, so every rule Carrel's requests meet applies, with no network and no key.

import { toHex } from "@dustinedwards/site-runtime/encoding";
import type { SiteAdapter } from "./adapter.js";
import { createSiteClient, type SiteClient } from "./client.js";
import { createSiteApi } from "./server.js";
import type { RateLimiter } from "./server/types.js";

export interface LocalClientOptions {
  /** Where adapter failures and contract breaches are logged. Defaults to console, as createSiteApi does. */
  log?: (entry: Record<string, unknown>) => void;
}

/** A key that lives only in this closure: the handler insists on one, and nothing outside can learn it. */
function inProcessKey(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** Lets every request through: one person in their own admin, in process, never a burst from the internet. */
const OPEN: RateLimiter = {
  idFromName: (name) => name,
  get: () => ({
    hit: async (rules) => ({
      ok: true,
      used: 0,
      limit: rules[0]?.limit ?? 0,
      retryAfterSeconds: 0,
      window: 0,
    }),
  }),
};

export function localClient(adapter: SiteAdapter, options: LocalClientOptions = {}): SiteClient {
  const key = inProcessKey();
  const api = createSiteApi({
    adapter,
    key,
    // One person in their own admin is not a burst from the internet; the site's own sign-in guards this door.
    limiter: OPEN,
    ...(options.log ? { log: options.log } : {}),
  });
  const handle = (async (input: RequestInfo | URL, init?: RequestInit) =>
    api.handle(new Request(input, init))) as typeof fetch;
  return createSiteClient({ baseUrl: adapter.site.origin, key, fetch: handle });
}
