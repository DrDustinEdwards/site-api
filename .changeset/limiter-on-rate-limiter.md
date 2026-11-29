---
"@dustinedwards/site-api": minor
---

`limiter` is the site's RateLimiter Durable Object namespace (site-runtime `./rate-limit/durable-object`), no longer a Workers `ratelimit` binding, which Cloudflare documents as approximate and which let requests past when measured. The package counts 120 a minute per key, exactly, under a `carrel:` prefix, and a missing or failing counter still fails closed (503). A site passes `env.RATE_LIMITER` and drops its `CARREL_RATE_LIMIT` binding; the binding is still taken until every site has moved, then removed. `memoryLimiter()` from `./testing` is the in-memory namespace for tests.
