---
"@dustinedwards/site-api": patch
---

Webmentions that did not get through are sent again, and only those. A target or endpoint that did not answer, or answered 429 or 5xx, now fails the webmention hook with the sends still owed written in its retry row, and each retry on the backoff sends just those, a removed link included: before, they were logged and forgotten. A site needs no migration. A hook of a site's own can do the same by throwing `UnfinishedHook` with the event its retry should run. The retries a cron makes are now kept in `hook_runs` too, so `GET /hooks/recent` can list a hook more than once for a change, the newest run last: before, a hook that failed once and then worked still read as failed. No route or schema changed, so the schema hash is the same.
