---
"@dustinedwards/site-api": minor
---

Look-alike code folded into one copy each. `SiteApiStore`'s tombstone, hook-run, prune and compact methods are required (every site uses `d1SiteApiStore`), and the `D1SiteApiStore` type is removed. New `offsetPage` (the page cut `orderAndPage` uses) and `hookError` (one hook's run, used by the request and the cron alike). The reference adapter reads PNGs with the upload step's own chunk reader and names files with `extensionFor` and Prelum's `slugify`.
