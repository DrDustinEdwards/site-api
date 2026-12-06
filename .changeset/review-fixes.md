---
"@dustinedwards/site-api": patch
---

Fixes from a full review. A stored hook retry whose event cannot be read is dropped and logged instead of aborting every maintenance pass and starving the rows behind it. A preview link answers 503 when the rate limiter is down, not "Too many requests". `site-api-live` escapes a remote body before printing it as a workflow annotation. The README and client comments no longer describe the removed schedule path or the alt rule dropped in 0.30.0.
