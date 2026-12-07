---
"@dustinedwards/site-api": patch
---

The IndexNow hook passes Prelum's `submitIndexNow` a `log`, so when no engine takes a ping the Worker log carries one `indexnow-refused` line with each engine's HTTP status or network error, beside the hook runner's `hook-failed`. It needs a Prelum that takes `log`; an older one ignores it.
