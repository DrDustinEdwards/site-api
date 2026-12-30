# @dustinedwards/site-api

## 1.1.2

### Patch Changes

- Four small fixes. The cron drops a kept change row whose event cannot be read, as it does a hook's: before, it threw and no row behind it was retried. The posts kit asks again when the confirm count for a trash is not the one it asked for: before, any count sent the trash through. When the site fails or does not answer in time, the kit says the item may or may not have changed and to reload: before, it said the item was left as it was, though the write may have landed. A changeset with more than one paragraph keeps its blank lines in CHANGELOG.md. No route or schema changed, so the schema hash is the same.
- Five media and hook fixes. A date embedded in a picture is kept only when the contract accepts it: before, an impossible one (month 13, February 30) was stored, and the upload and every media list holding the file answered 500. A hook retry row put again keeps its newer event: before, a change whose tombstone failed lost its mark that the hooks were queued, so the cron ran them a second time. A cut-off JPEG or PNG that cannot be cleaned is named in the log as `media_strip_unreadable`: before, it was stored with its private fields and nothing said so. A delete whose R2 call fails tries once more and then logs `media-bytes-left` as an error: before, the row was gone and the file stayed served with nothing left to delete it. Emptying the trash leaves a file that was restored while it ran. No route or schema changed, so the schema hash is the same.
- A media write that sends a field the site's table has no column for now says so. Upload, import, alt, and credit answers take an optional `warnings`, which names the `decorative`, `copyright`, `licenseUrl`, or `acquireLicenseUrl` values that were not saved; the rest of the write is saved as before. A site needs no migration. The schema hash moves.
- Three media fixes. The admin kit's empty-trash deletes only the files it listed and the person confirmed (up to 200): before, it kept sending rounds and could delete up to 2,000, including files never shown. An upload of a file whose earlier copy was since replaced with another picture is stored as a new file: before, it was answered as a duplicate of the replaced file and nothing was stored. On a site with a store, `POST /media/suggestions` takes a picture up to the media limit: before, it stopped at 4 MB. No route or schema changed, so the schema hash is the same.
- Four fixes to the webmention sender. A live page that has sent webmentions and comes back with no content to read (no `.h-entry .e-content`, `<article>` or `<main>`: an error page answered 200, or another type) now fails the hook, so the store runs it again: before, every earlier target was told the link was gone and the page's targets were cleared. A run tells the removed links first, then the page's links, 100 in all, and keeps each earlier target it did not tell for the next run: before, a removal behind 100 links was never told and was forgotten. The DNS check ends at the hook's 20 second budget (`OutboundOptions.signal`, and `guardedFetch` passes its own `signal` on): before, each lookup ran on its own 5 seconds. The body of a target that is not HTML is given up, so its connection is freed. No route or schema changed, so the schema hash is the same.
- Webmentions that did not get through are sent again, and only those. A target or endpoint that did not answer, or answered 429 or 5xx, now fails the webmention hook with the sends still owed written in its retry row, and each retry on the backoff sends just those, a removed link included: before, they were logged and forgotten. A site needs no migration. A hook of a site's own can do the same by throwing `UnfinishedHook` with the event its retry should run. The retries a cron makes are now kept in `hook_runs` too, so `GET /hooks/recent` can list a hook more than once for a change, the newest run last: before, a hook that failed once and then worked still read as failed. No route or schema changed, so the schema hash is the same.

## 1.1.1

### Patch Changes

- Media uploads refuse three more kinds of SVG: one whose event handler name is spelled with a character reference, one whose animation sets a handler or a link, and one that loads from outside the file (`use`, `image` or `feImage` pointing anywhere but `#id` or, for a picture, raster `data:`; a `url()` that is not `#id`; `@import`). An ordinary drawing, with its own gradients, clips, `use` by id, embedded raster pictures and animated shapes, uploads as before. No route or schema changed, so the schema hash is the same.

## 1.1.0

### Minor Changes

- A site can add its own routes under `/api/carrel/v1`: `routes` on `createSiteApi` and `standardSiteApi` takes `SiteRoute`s, which run behind the same key check and rate limit as the contract's routes, after them, and are safe to retry under a change id on a site with a store. No contract route or schema changed, so the schema hash is the same.

## 1.0.0

### Major Changes

- First stable release, 1.0.0. The public API is now stable: breaking changes from here on need a new major version. No code, token or class changes in this release.

## 0.55.0

### Minor Changes

- `d1MediaStore` now keeps the decorative flag and the rights fields (`copyright`, `licenseUrl`, `acquireLicenseUrl`). Before, the store dropped them on every write, so a site on the standard tables lost a "decorative" choice. `MEDIA_LIBRARY_RIGHTS_SQL` adds the four columns to `media`. A site opts in with `d1MediaStore(db, { keeps: { decorative: true, rights: true } })` after running it; without `keeps` nothing changes, and `MEDIA_LIBRARY_SQL` and the Drizzle `media` mirror stay as they were. `mediaWithRights` is the Drizzle mirror of the table after that SQL.
- New `textMediaLibrary(env, { table, url, prefix, usage, suggest })`: `mediaLibrary` for a site whose pages are rows of one table with `published` and `draft` text (indgamers.com's `entries`, julieedwards.info's `sections`), over the standard `media` tables, with the network's picture limits, shrink and dated keys. A file is in use while a row's published text or draft names its address; `textMediaInUse(table)` is that check as the `inUse` SQL.

### Patch Changes

- A content write's page read now throws when the store cannot be read, instead of answering "no page". Before, a read error before a delete skipped its 410 tombstone, and a read error while the cron recovered a delete made a still-published page look gone and dropped its retry. Now a failed read before a write refuses the write; one after it leaves the change row for the cron's backoff.
- The IndexNow hook passes Prelum's `submitIndexNow` a `log`, so when no engine takes a ping the Worker log carries one `indexnow-refused` line with each engine's HTTP status or network error, beside the hook runner's `hook-failed`. It needs a Prelum that takes `log`; an older one ignores it.
- The README's per-version change notes moved to `docs/changes.md`, and the README documents the 410 answer for a removed page (the `#gone` its problem type points at).
- More fixes from the review. The posts list's Scheduled and Draft counts under a search count only the held publishes the search found. A write's claim holds no more than a JSON body's 4 MB for a route that is not an upload (the media limit applies to an upload and a replacement only). The webmention hook keeps as a page's targets only the ones it told (the first 100). `guardedFetch` drops `Authorization`, `Cookie` and `Proxy-Authorization` on a redirect to another origin. A failed cancel of a held schedule after a trash, unpublish or delete no longer fails the item: the write stands with its Undo and the outcome says the schedule is still held. A mention sweep with nothing expired says so, instead of asking to remove 0. IPTC text that is not UTF-8 is read as Latin-1. `fileNameFor` cuts a long name's stem, never its extension, and shares the extension table with the media library. The mentions conformance check re-reads the mention from a wider page. The summary reads its counts in parallel. The README no longer shows the removed `content.schedule` and `schedules` adapter groups, and points to `docs/changes.md` where it said "above".
- More fixes from the review. A media page asks the site's reference check about its own files, and about every file only for the `unattached` lens or the `used` sort. `localClient` no longer imports the test helpers (its own always-open limiter). The conformance suite gives each request a timeout (`timeoutMs`, 30 s by default) so a site that never answers fails its check instead of hanging the run. `stripMetadata` logs `media_strip_unreadable` (type and reason, never bytes) when it must hand a file back unwalked. The media admin's shared helpers moved to `admin/media/shared.ts`, ending the circular value imports among its files. The reference adapter refuses to publish a post that is in the trash, as a real site does. `orNull` says in its doc that it also reads a 400 as no such item.
- Fixes from a full review. A stored hook retry whose event cannot be read is dropped and logged instead of aborting every maintenance pass and starving the rows behind it. A preview link answers 503 when the rate limiter is down, not "Too many requests". `site-api-live` escapes a remote body before printing it as a workflow annotation. The README and client comments no longer describe the removed schedule path or the alt rule dropped in 0.30.0.

## 0.54.0

### Minor Changes

- Scheduling has moved to Carrel (0.53 began it): it holds a scheduled post (or a live post's waiting update) and publishes it when its time comes, so a site never stores a post the public may not see yet. Removed: the `/content/:id/schedule` routes, `ScheduleInput`, `ScheduledUpdate`, `ScheduledUpdateSummary` and `ScheduleCancelQuery`, the `scheduled` status, `publishAt` and `scheduledUpdate` on content, `capabilities.scheduledUpdates`, the adapter's `schedule` and `schedules`, `SchedulesAdapter` and `DueSchedule`, `./schedules` (`d1ScheduledUpdates`, `SCHEDULED_UPDATES_SQL`; `utc` stays at the root, and `D1Like` and `D1StatementLike` are now in `./store`), the `scheduledUpdates` Drizzle mirror, the client's `schedule`, `scheduledUpdate` and `cancelSchedule`, the `schedule` and `unschedule` hook actions, `PublishEvent.trigger`, and the standard `purge` hook (a request's write is purged by `purgeAfterWrite`). `PublishEvent.path` and `url` are never null. `runSchedules` and `runSchedulesOrThrow` are removed: a site's cron calls `runMaintenance`, and `SCHEDULE_BATCH_LIMIT` becomes `MAINTENANCE_BATCH_LIMIT`. A publish with a future `publishedAt` is still refused. The posts kit takes the host's schedules as `ContentSource.schedules` (`ScheduleStore`, `HeldSchedule`): a draft with a publish held is listed as `scheduled`, and reschedule, cancel, unpublish, trash and delete act on what the host holds. `liveSaveWarning(status, held)` takes the status and the held schedule, and the kit's fallback to a site's own schedules (0.53) is gone.

## 0.53.0

### Minor Changes

- Look-alike code folded into one copy each. `SiteApiStore`'s tombstone, hook-run, prune and compact methods are required (every site uses `d1SiteApiStore`), and the `D1SiteApiStore` type is removed. New `offsetPage` (the page cut `orderAndPage` uses) and `hookError` (one hook's run, used by the request and the cron alike). The reference adapter reads PNGs with the upload step's own chunk reader and names files with `extensionFor` and Prelum's `slugify`.
- Carrel holds scheduled posts (Dustin, 2026-12-05), so a site need hold none. `api.runMaintenance()` is the site cron's upkeep without schedules (prune the store, empty the trash, retry failed hooks); `content.schedule` is optional, and a schedule sent to a site without it is refused; `utc` is exported from the package root, and a summary's `publishAt` is optional (a site that holds no schedules leaves it out). The posts kit takes the host's schedules as `ContentSource.schedules` (`ScheduleStore`, `HeldSchedule`): reschedule, cancel, unpublish, trash and delete act on what the host holds. A host that passes no `schedules` gets the site's own, through its schedule routes, as before. The site-side schedule path (`runSchedules`, `./schedules`, the schedule routes, the `scheduled` status) is removed in the next release, once no site uses it.
- `limiter` takes only the RateLimiter Durable Object namespace. The Workers `ratelimit` binding is no longer accepted, and the `RateLimitBinding` type is removed: every site passes its `RATE_LIMITER` since 0.52.0.

### Patch Changes

- The reference adapter's preview escapes with site-runtime's `escapeHtml` instead of a local copy.

## 0.52.0

### Minor Changes

- `limiter` is the site's RateLimiter Durable Object namespace (site-runtime `./rate-limit/durable-object`), no longer a Workers `ratelimit` binding, which Cloudflare documents as approximate and which let requests past when measured. The package counts 120 a minute per key, exactly, under a `carrel:` prefix, and a missing or failing counter still fails closed (503). A site passes `env.RATE_LIMITER` and drops its `CARREL_RATE_LIMIT` binding; the binding is still taken until every site has moved, then removed. `memoryLimiter()` from `./testing` is the in-memory namespace for tests.

## 0.51.1

### Patch Changes

- A refused write no longer leaves its change row behind. 0.51.0 dropped the row only when the route answered a refusal, not when it threw one (a version conflict, an invalid body), so the cron could later finish the refused write as if it had happened once another write moved the item, and send its hooks a second, wrong time. Any answer under 500 now drops the row.

## 0.51.0

### Minor Changes

- A content write's tombstone and publish hooks survive a Worker that stops partway. With a store, the package keeps the change in `hook_retries` before the write runs, then keeps the tombstone and queues a row for each hook that hears it before dropping the change. Each hook's row is dropped once it works. A Worker that stops after the write leaves those rows, and `runSchedules` finishes them: it reads the item again, and when its version moved (the write happened) keeps the tombstone and sends the hooks, and when it did not, drops the row. A tombstone the store could not keep is no longer only logged: it is tried again on `HOOK_BACKOFF_MINUTES`, and one given up is logged as `site_api_change-gave-up` at error level, which site-runtime's error reporting sends on. An applied schedule is kept the same way. No migration, route or body change; a site gets it by repinning.

## 0.50.1

### Patch Changes

- The audio signatures are `audio/mpeg` and `audio/mp4` only, the two formats podcast apps play and the only ones a site uploads. `audio/aac`, `audio/wav`, `audio/ogg` and `audio/flac` (added in 0.50.0, used by no site) are gone, so a site that sends one gets no signature check from the package.

## 0.50.0

### Minor Changes

- `checkUpload` is exported, and it knows the signatures of audio: `audio/mpeg` (an ID3 tag or an MPEG frame), `audio/aac` (ADTS), `audio/mp4`, `audio/wav`, `audio/ogg` and `audio/flac`. Each reads only the file's first bytes, so a site that streams a large episode to storage can check its head and store the type it checked instead of the one the browser sent.

## 0.49.2

### Patch Changes

- `Stored` and `StoredMedia` are exported from `./testing`. `memoryAdapter` returns them, and a project with a composite tsconfig failed to typecheck (TS2883) when it kept the result.
- `utc` is exported from `./schedules` again. 0.49.1 made it private by mistake, and sites import it.

## 0.49.1

### Patch Changes

- A rendered preview and a model's media suggestions no longer purge the site's stored pages. A caller without the key is rate limited by its IPv6 /64 (site-runtime's `clientIp`), as everywhere else. A retry that took over a stale write claim can no longer be overwritten by the first write finishing late: `finishWrite` and `releaseWrite` take the `at` of the claim they made. The preview-link error page has a heading. The install example names no old tag.
  A file's detail looks up its twins by hash in SQL instead of reading the whole library; `MediaLibraryStore` gains `twins`.

## 0.49.0

### Minor Changes

- A site's pass (runSchedules) now runs two prunes about once a day: preview links that expired or were revoked more than 30 days ago are deleted (the store's new `prunePreviewLinks`), and the media change log drops each entry a newer one for the same file replaced (the store's new `compactMediaChanges`; a site without the standard media tables is skipped). A poll of the change log answers the same and the newest entry stays, so cursors keep working. No schema change.

### Patch Changes

- Revoking a preview link by its id prefix reads a range of the primary key instead of scanning the table with LIKE.

## 0.48.7

### Patch Changes

- Mark the package side-effect free so a Worker bundles only the modules it imports.

## 0.48.6

### Patch Changes

- Refuse an SVG that carries an XSLT stylesheet instruction or the XSLT namespace.

## 0.48.5

### Patch Changes

- Refuse an SVG that declares an encoding other than UTF-8 or holds an ESC byte, which a browser can use to hide a script keyword from the check.

## 0.48.4

### Patch Changes

- Refuse an SVG whose script element has a non-ASCII namespace prefix, or whose DTD declares an attribute or element.

## 0.48.3

### Patch Changes

- Refuse an SVG whose event handler follows a tab or line break, and one that hides markup in an `<!ENTITY>`.

## 0.48.2

### Patch Changes

- Refuse an SVG link whose `javascript:` scheme is split by a tab or line break.

## 0.48.1

### Patch Changes

- Refuse an SVG whose script hides behind a namespace prefix or an entity in a link, purge after a write whose id starts with `preview-links`, time out a site that does not answer, check the limits before a suggestion reads a file, and log the webmention and gone-check lines through the scrubbing logger.

## 0.48.0

### Minor Changes

- `waitingUpdates(db)` replaces `d1ScheduledUpdates().waiting()`. A Worker that never lists waiting updates no longer bundles it.

## 0.47.0

### Minor Changes

- The admin entry no longer re-exports `localClient` (it stays in `./client`), `askFirst` or the types nothing imports (`Fields`, `IntentInput`, `Outcome`, `ConfirmRequest`, `PostRow`, `PostIntent`, `PostSort`, `MediaRow`, `MediaIntent`, `MediaSuggestionView`, `MentionFilter`, `MentionIntent`); `./client` no longer exports `LocalClientOptions`, `./conformance` `ConformanceCheck` and `ConformanceProbe`, `./schedules` `D1ScheduledUpdates`.
- `orderAndPage` sorts and cuts a content list a site holds in memory, and `d1ScheduledUpdates().waiting()` lists every waiting update, so a site's adapter stops carrying its own copy of each.

## 0.46.16

### Patch Changes

- `schemaHash()` returns a hash recorded in `src/schema-hash.ts` instead of building every schema as JSON Schema in each site's Worker, which takes about 12 KiB raw (2.6 KiB gzip) out of every Worker. `test/schema-hash.test.ts` recomputes it and fails when the record is stale (`UPDATE_SCHEMA_HASH=1 npx vitest run test/schema-hash.test.ts` rewrites it). The hash value is unchanged.

## 0.46.15

### Patch Changes

- The schedule run drops the 410 markers the conformance probe's deleted posts leave once they are an hour old (`store.pruneProbeGone`, a path ending in `carrel-conformance-…`), so an hourly probe no longer adds a `gone_paths` row each run. A real tombstone is kept.

## 0.46.14

### Patch Changes

- A smaller Worker bundle: the webmention hook shares one log helper and one body-discard helper with the outbound guard and media import, and the IndexNow hook no longer passes a request address its own origin check made unreachable.

## 0.46.13

### Patch Changes

- The webmention hook no longer fails when the changed page answers 404 or 410 because it was trashed, deleted or unpublished after the event; it tells the page's earlier targets and stops.

## 0.46.12

### Patch Changes

- The conformance probe credits the author the config names (`author`), for a site that credits only names it knows: foxing.app refused "Conformance Probe".

## 0.46.11

### Patch Changes

- A conformance step that a site refuses now reports the refusal's own message beside its code, so the report says which field the site refused.

## 0.46.10

### Patch Changes

- The conformance probe sends the share image as a site-absolute path again, and as a whole address only when the config sets `imageAsUrl` (foxing.app), because dustinedwards.info refuses a full URL.

## 0.46.9

### Patch Changes

- One `notImplemented` helper for the refusals the server routes repeat, which shortens a site's bundle.

## 0.46.8

### Patch Changes

- Build without comments, so a site's unminified Worker bundle no longer carries them.

## 0.46.7

### Patch Changes

- The gateway's check for a write that changes nothing public is a few bytes smaller, so a site close to its Worker size budget takes 0.46.3's purge fix without going over.

## 0.46.6

### Patch Changes

- The conformance probe post's cleanup also looks under its renamed id, so a rename that moved the post and then answered an error no longer leaves the probe post on the site (dustinedwards.info kept one and its deploy failed).

## 0.46.5

### Patch Changes

- The conformance probe post writes its share image as a whole address, since a site may check the field as a URL (foxing.app refused a bare path). The reference adapter now declares the search fields.

## 0.46.4

### Patch Changes

- The conformance probe post asks again, for up to `hookWaitMs`, for the public page it expects to have changed (a 200 after a publish, a 301 after a rename, a 410 after a delete): a stored page is purged after the write answers, so the old answer can outlive it for a moment.

## 0.46.3

### Patch Changes

- The gateway step no longer purges the stored pages after a preview link write or a draft saved on an item that is not live. Every Carrel autosave and every conformance probe wiped all of a site's cached pages.
- The conformance probe post can start from the site's own new-post source (`newSource`), so a site that requires a slug, a date or JSON fields beyond a title is probed with a post it accepts.

## 0.46.2

### Patch Changes

- The probe post's conformance run now trashes it before every delete on a site that has a content trash, so a site that deletes only from the trash (germomics) no longer keeps the probe post it was meant to remove.

## 0.46.1

### Patch Changes

- `runSchedulesOrThrow` keeps the database's message as the cause of its "schedule(s) failed" error when every failed schedule was the database being down (site-runtime's `isDatabaseDown`), so a cron job's `runJobs` records it for /health as a warning and not as a site error.

## 0.46.0

### Minor Changes

- `mediaSuggester` takes `outcomeKv: (env) => env.APP_KV` and keeps each call's outcome there for site-runtime's `aiOutcomeCheck("alt-text", kv)`, so a suggester that fails every call shows on a site's /health. Left out, nothing is kept.

## 0.45.0

### Minor Changes

- The media kit's `alt`, `caption` and `credit` intents now need `publish` on a file a page uses (the file's `usedBy` is not empty), because those words show on that page. Someone with only `edit` still changes them on a file nothing uses yet.

## 0.44.0

### Minor Changes

- The posts list's `preview-link` now needs the `publish` permission, not `edit`, because a preview link shows a draft to anyone who has the address. A made link is recorded through the source's `record` hook as `post-preview-link`, under the change id sent with it. Hosts that map `record` kinds to their own history add that kind.

## 0.43.0

### Minor Changes

- The rate limit follows the caller, not its address. The key is checked first: a request with the site key is counted
  under the key holder (`site-key`), and one without it under its address (`ip:<address>`), refused after the limit as
  before. A Worker's subrequest from another Cloudflare zone carries `CF-Connecting-IP: 2a06:98c0:3600::103` for every
  Worker ([Cloudflare HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip-in-worker-subrequests)),
  so the address key let any Worker on Cloudflare spend Carrel's 120 a minute; the
  [Rate Limiting binding docs](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#best-practices)
  advise an API key over an IP. Shareable preview links are still counted by address, now as `ip:<address>`. Nothing
  changes in a site: the same binding and limit serve both counters.

## 0.42.1

### Patch Changes

- site-runtime and Prelum (`@drdustinedwards/site-helpers`) are no longer peer dependencies. Neither is on the npm
  registry, so npm cannot resolve a peer range for them: whenever a site's lockfile update moved site-api together with
  site-runtime or Prelum (Renovate's "network packages" update), `npm install` failed with ERESOLVE and every such update
  stayed red. A site still installs both beside site-api (site-runtime 0.143.0 or later, Prelum 0.49.0 or later), which
  every site already does, so there is still one copy of each; devkit-shared's pin check keeps them current. The exact
  tags stay as devDependencies for site-api's own tests.
