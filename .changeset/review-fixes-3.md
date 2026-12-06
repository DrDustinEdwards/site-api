---
"@dustinedwards/site-api": patch
---

More fixes from the review. A media page asks the site's reference check about its own files, and about every file only for the `unattached` lens or the `used` sort. `localClient` no longer imports the test helpers (its own always-open limiter). The conformance suite gives each request a timeout (`timeoutMs`, 30 s by default) so a site that never answers fails its check instead of hanging the run. `stripMetadata` logs `media_strip_unreadable` (type and reason, never bytes) when it must hand a file back unwalked. The media admin's shared helpers moved to `admin/media/shared.ts`, ending the circular value imports among its files. The reference adapter refuses to publish a post that is in the trash, as a real site does. `orNull` says in its doc that it also reads a 400 as no such item.
