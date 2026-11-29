---
"@dustinedwards/site-api": minor
---

`limiter` takes only the RateLimiter Durable Object namespace. The Workers `ratelimit` binding is no longer accepted, and the `RateLimitBinding` type is removed: every site passes its `RATE_LIMITER` since 0.52.0.
