---
"@dustinedwards/site-api": patch
---

Four fixes to the webmention sender. A live page that has sent webmentions and comes back with no content to read (no `.h-entry .e-content`, `<article>` or `<main>`: an error page answered 200, or another type) now fails the hook, so the store runs it again: before, every earlier target was told the link was gone and the page's targets were cleared. A run tells the removed links first, then the page's links, 100 in all, and keeps each earlier target it did not tell for the next run: before, a removal behind 100 links was never told and was forgotten. The DNS check ends at the hook's 20 second budget (`OutboundOptions.signal`, and `guardedFetch` passes its own `signal` on): before, each lookup ran on its own 5 seconds. The body of a target that is not HTML is given up, so its connection is freed. No route or schema changed, so the schema hash is the same.
