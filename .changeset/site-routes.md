---
"@dustinedwards/site-api": minor
---

A site can add its own routes under `/api/carrel/v1`: `routes` on `createSiteApi` and `standardSiteApi` takes `SiteRoute`s, which run behind the same key check and rate limit as the contract's routes, after them, and are safe to retry under a change id on a site with a store. No contract route or schema changed, so the schema hash is the same.
