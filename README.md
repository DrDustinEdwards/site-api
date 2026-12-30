# site-api

The standard site API every Dustin Edwards site includes so Carrel can list, edit and publish its content. No keys or content live here.

Each site mounts one handler at `/api/carrel/v1` and implements an adapter over its own storage and render. Carrel talks to every site through the same contract, with one key per site.

## Install

Installed by git tag, never from a registry:

```sh
npm install github:DrDustinEdwards/site-api#vX.Y.Z
```

Use the newest release tag (the releases page lists it). A site also installs `@dustinedwards/site-runtime` and `@drdustinedwards/site-helpers` (Prelum) beside it: they are not peer dependencies, because neither is on the npm registry and npm cannot resolve a peer range for them (Changes in 0.42.1, CHANGELOG.md).

npm builds `dist/` on install through the `prepare` script.

Node: `engines` in `package.json` is a range (`>=26.11.1`) because this is a library that sites install; `.nvmrc` pins the one version, 26.13.1, that CI runs.

## Mount it on a site

```ts
import { createSiteApi } from "@dustinedwards/site-api";

const api = createSiteApi({
  adapter: mySiteAdapter(env), // the site's own storage and render
  key: env.CARREL_SITE_KEY, // wrangler secret put CARREL_SITE_KEY
  limiter: env.RATE_LIMITER, // the site's RateLimiter Durable Object (site-runtime)
});

if (api.matches(request)) return api.handle(request, ctx);
```

Every Carrel site tells search engines when a page changes, through the IndexNow publish hook over Prelum's `submitIndexNow` (the site serves its key file with Prelum's `keyFileResponse`), and runs the package's maintenance pass from a cron (it empties the content trash and retries failed hooks). A site holds no scheduled posts: Carrel keeps each one and publishes it when its time comes.

```ts
import { createSiteApi, indexNowHook } from "@dustinedwards/site-api";
import { submitIndexNow } from "@drdustinedwards/site-helpers/indexnow";

const api = createSiteApi({
  // ...as above
  hooks: [indexNowHook({ submit: submitIndexNow, origin: SITE_ORIGIN, key: INDEXNOW_KEY })],
});

export default {
  fetch(request, env, ctx) {
    /* ...as above */
  },
  // wrangler.jsonc: "triggers": { "crons": ["* * * * *"] }
  scheduled(controller, env, ctx) {
    ctx.waitUntil(api.runMaintenance({ now: new Date(controller.scheduledTime) }));
  },
};
```

From v0.17.0 a site with D1 also passes the package a store, for safe retries, preview links, hook retries and the webmentions it sends ([Changes in v0.17.0](docs/changes.md)):

```ts
import { webmentionHook } from "@dustinedwards/site-api";
import { d1SiteApiStore } from "@dustinedwards/site-api/store";

const store = d1SiteApiStore(env.DB); // migration: SITE_API_STORE_SQL (it holds every table; SITE_API_STORE_SQL_V0_21 and SITE_API_STORE_SQL_V0_22 are the parts a site that applied it earlier adds)
const api = createSiteApi({
  // ...as above
  store,
  hooks: [indexNowHook({/* ... */}), webmentionHook({ store })],
});

// in fetch, before the handler:
if (api.matchesPreviewLink(request)) return api.servePreviewLink(request);
// v0.22.0, in the site's not-found path: a deleted or trashed live page answers 410.
if (await store.isGone(url.pathname)) return tombstoneResponse(request);
```

The guard runs in this order: prefix, key check, rate limit, key refusal, route.

- **Prefix.** A request outside `/api/carrel/v1` is never served, whatever key it carries.
- **Key.** A bearer key, compared in constant time by SHA-256 digest. A site key shorter than 32 characters refuses every request.
- **Rate limit.** A request with the key is counted under the key holder (`site-key`); one without it under its address (`ip:<address>`), and is refused only after the limit. A Worker's subrequest from another Cloudflare zone arrives with the same `CF-Connecting-IP` for every Worker, `2a06:98c0:3600::103` ([Cloudflare HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip-in-worker-subrequests)), so an address key would let any Worker spend Carrel's limit; the [Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#best-practices) advises an API key over an IP. The limit is 120 a minute per key, counted exactly on the site's RateLimiter Durable Object under a `carrel:` prefix. A missing or failing counter fails closed.
- **Route.** An unknown route is refused. A caller without the key cannot tell which routes exist.

The key reaches only this prefix. It cannot deploy, configure, manage users or touch code.

### A site's own routes

A site that needs a route the contract does not carry passes it as `routes` (to `createSiteApi` or `standardSiteApi`), and it runs behind the guard above: no second copy of the key check or the limit.

```ts
import { NotFoundError, RefusedError, type SiteRoute } from "@dustinedwards/site-api";

const routes: SiteRoute[] = [
  {
    method: "POST",
    pattern: /^\/releases\/([^/]+)\/chapters$/, // matched against the path after /api/carrel/v1
    query: true, // the route reads its own query; without this any query is refused
    maxBodyBytes: 6_000_000, // the most a write's body may be when it is read for a retry; default 4,000,000
    run: async (match, url, request) => Response.json(await saveChapter(match[1], request)),
  },
];
```

- The contract's routes are matched first, so a site route adds a path and never replaces one. A caller without the key cannot tell it from an unknown route.
- What `run` throws is answered as a contract route's is: `NotFoundError` 404, `RefusedError` 422, anything else 500 `internal`.
- On a site with a `store`, a write that carries a change id (`?changeId=`, or `changeId` in a JSON body) is safe to retry: the same request gets its first answer back and `run` is not called again.
- Mounted through `siteApiStep`, a write here purges the stored pages only when the route says `purges: true`.
- These routes are the site's own. They are not in the schema hash or `meta.capabilities`, and Carrel calls one only because it knows that site.

`limiter` is the site's RateLimiter Durable Object namespace, the one its other limits use (site-runtime's `./rate-limit/durable-object`, exported by the Worker and bound in `wrangler.jsonc`). Not a Workers `ratelimit` binding: Cloudflare documents it as approximate and per location, and it let requests past when measured. Tests pass `memoryLimiter()` from `./testing`.

## The contract

All paths sit under `/api/carrel/v1`. Bodies are JSON, checked on the way in and on the way out. An adapter that answers outside the contract is reported as a site failure, and its body is never passed on.

| Group                        | Route                                                                                                | Body in                                       | Answer                                                                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| meta                         | `GET /meta`                                                                                          |                                               | `Meta`: package version, schema hash, site, capabilities                                                                                                                          |
| content                      | `GET /content?status&q&sort&dir&kind&tag&author&publishedAfter&publishedBefore&trashed&cursor&limit` |                                               | `ContentList`, with `total` and `sorted` where the site gives them (`sort` and `dir` are v0.6.0; the filters and `trashed` v0.17.0)                                               |
| content                      | `GET /content/:id`                                                                                   |                                               | `ContentDoc`: summary, markdown source, version                                                                                                                                   |
| content                      | `PUT /content/:id/draft`                                                                             | `SaveDraftInput`                              | `WriteResult`                                                                                                                                                                     |
| content                      | `POST /content/:id/publish`                                                                          | `PublishInput`                                | `WriteResult`                                                                                                                                                                     |
| content                      | `POST /content/:id/unpublish`                                                                        | `UnpublishInput`                              | `WriteResult`                                                                                                                                                                     |
| content                      | `GET /content/:id/revisions`                                                                         |                                               | `RevisionList`, newest first                                                                                                                                                      |
| content                      | `GET /content/:id/diff?from&to`                                                                      |                                               | `Diff`: a unified patch; `to` defaults to current                                                                                                                                 |
| content                      | `GET /content/:id/revisions/:version`                                                                |                                               | `RevisionSource`: the source as it was at that version (v0.3.0)                                                                                                                   |
| content                      | `DELETE /content/:id?expectedVersion&changeId`                                                       |                                               | `ContentDeleteResult` (v0.3.0, optional per site: `501` where the adapter has no `delete`)                                                                                        |
| content                      | `PUT /content/:id/tags`                                                                              | `ContentTagsInput`                            | `WriteResult` (v0.6.0, optional per site: `501` where the adapter has no `setTags`)                                                                                               |
| content                      | `POST /content/:id/rename`                                                                           | `RenameInput`                                 | `RenameResult` (v0.17.0, optional per site)                                                                                                                                       |
| content                      | `POST /content/:id/trash`                                                                            | `ContentTrashInput`                           | `WriteResult` (v0.17.0, optional per site)                                                                                                                                        |
| content                      | `POST /content/:id/restore`                                                                          | `ContentTrashInput`                           | `WriteResult`, always a draft (v0.17.0, optional per site)                                                                                                                        |
| content                      | `GET /content/:id/backlinks`                                                                         |                                               | `BacklinkList`: the posts that link to this one (v0.22.0, optional per site)                                                                                                      |
| content                      | `PUT /content/:id/transcript`                                                                        | `TranscriptInput`                             | `TranscriptWriteResult`: the item's version, unchanged, and the new `transcriptVersion` (v0.36.0, optional per site)                                                              |
| hooks                        | `GET /hooks/recent?changeId`                                                                         |                                               | `HookRunList`: each publish hook's run for that change (v0.22.0, with a store)                                                                                                    |
| preview                      | `POST /preview`                                                                                      | `PreviewInput`                                | the full page HTML from the site's own pipeline                                                                                                                                   |
| preview                      | `POST /preview-links`                                                                                | `PreviewLinkInput`                            | `201 PreviewLink` (v0.17.0, with a store)                                                                                                                                         |
| preview                      | `GET /preview-links?id`                                                                              |                                               | `PreviewLinkList` (v0.17.0, with a store)                                                                                                                                         |
| preview                      | `DELETE /preview-links/:linkId?changeId`                                                             |                                               | `PreviewLinkRevokeResult` (v0.17.0, with a store)                                                                                                                                 |
| media                        | `GET /media?q&tag&trashed&lens&sort&dir&orientation&kind&cursor&limit`                               |                                               | `MediaList` (`tag` and `trashed=only` are v0.4.0; `lens`, `sort`, `dir`, `total` and `sorted` v0.6.0; `orientation`, `kind` and `changeCursor` v0.13.0)                           |
| media                        | `GET /media?changedSince&limit`                                                                      |                                               | `MediaList` of the files changed since, with `removed` and `moreChanges` (v0.13.0, optional)                                                                                      |
| media                        | `POST /media?filename&alt&decorative&resize&changeId`                                                | the file's own bytes, typed by `Content-Type` | `201 MediaUploadResult`, or `200` with `duplicateOf` (`resize` and the answer's extras are v0.13.0; `alt` or `decorative=yes` was required from v0.19.0 to v0.30.0; now optional) |
| media                        | `POST /media/import`                                                                                 | `MediaImportInput`                            | `201 MediaUploadResult`, or `200` with `duplicateOf` (v0.13.0, optional)                                                                                                          |
| media                        | `POST /media/suggestions?url`                                                                        | the file's own bytes, or none with `url`      | `MediaFileSuggestions`: the site's model's alt text and tags before an upload, nothing stored (v0.19.0, optional)                                                                 |
| media                        | `GET /media/:id`                                                                                     |                                               | `MediaDetail`: the file and every place it is used                                                                                                                                |
| media                        | `DELETE /media/:id?changeId`                                                                         |                                               | `MediaDeleteResult`, or `422 refused` naming each use                                                                                                                             |
| media                        | `PUT /media/:id/alt`                                                                                 | `MediaAltInput`                               | `MediaWriteResult` (v0.4.0, optional)                                                                                                                                             |
| media                        | `PUT /media/:id/tags`                                                                                | `MediaTagsInput`                              | `MediaWriteResult` (v0.4.0, optional)                                                                                                                                             |
| media                        | `PUT /media/:id/focus`                                                                               | `MediaFocusInput`                             | `MediaWriteResult` (v0.10.1, optional)                                                                                                                                            |
| media                        | `PUT /media/:id/caption`                                                                             | `MediaCaptionInput`                           | `MediaWriteResult` (v0.10.1, optional)                                                                                                                                            |
| media                        | `PUT /media/:id/file?filename&expectedVersion&changeId`                                              | the new bytes, typed by `Content-Type`        | `MediaReplaceResult` (v0.10.1, optional)                                                                                                                                          |
| media                        | `PUT /media/:id/credit`                                                                              | `MediaCreditInput`                            | `MediaWriteResult` (v0.13.0, optional)                                                                                                                                            |
| media                        | `POST /media/:id/transform`                                                                          | `MediaTransformInput`                         | `MediaTransformResult` (v0.13.0, optional)                                                                                                                                        |
| media                        | `GET /media/:id/history`                                                                             |                                               | `MediaHistory`: the file's bytes, newest first (v0.13.0, optional)                                                                                                                |
| media                        | `POST /media/:id/revert`                                                                             | `MediaRevertInput`                            | `MediaTransformResult` (v0.13.0, optional)                                                                                                                                        |
| media                        | `GET /media/:id/suggestions`                                                                         |                                               | `MediaSuggestions`: the site's model's tags and alt text, never applied (v0.13.0, optional)                                                                                       |
| media                        | `POST /media/:id/trash`                                                                              | `MediaTrashInput`                             | `MediaWriteResult` (v0.4.0, optional)                                                                                                                                             |
| media                        | `POST /media/:id/restore`                                                                            | `MediaTrashInput`                             | `MediaWriteResult` (v0.4.0, optional)                                                                                                                                             |
| media                        | `POST /media/trash/empty`                                                                            | `MediaTrashEmptyInput`                        | `MediaTrashEmptyResult` (v0.4.0, optional)                                                                                                                                        |
| media                        | `POST /media/bulk`                                                                                   | `MediaBulkInput`                              | `MediaBulkResult` (v0.4.0, optional)                                                                                                                                              |
| media                        | `POST /media/resize-pass`                                                                            | `MediaResizePassInput`                        | `MediaResizePassResult`, one outcome per file (v0.13.0, optional)                                                                                                                 |
| mentions                     | `GET /mentions?status&q&targetId&cursor&limit`                                                       |                                               | `MentionList` with the whole queue's `counts` and what a sweep would remove (v0.5.0, optional per site)                                                                           |
| mentions                     | `POST /mentions/:id/decide`                                                                          | `MentionDecideInput`                          | `MentionWriteResult` (v0.5.0)                                                                                                                                                     |
| mentions                     | `DELETE /mentions/:id?expectedVersion&changeId`                                                      |                                               | `MentionDeleteResult` (v0.5.0)                                                                                                                                                    |
| mentions                     | `POST /mentions/sweep`                                                                               | `MentionSweepInput`                           | `MentionSweepResult` (v0.5.0)                                                                                                                                                     |
| insight                      | `GET /insight/not-found?days&limit&includeProbes`                                                    |                                               | `NotFoundReport`: the site's most-hit missing paths and who linked to them (v0.16.0, optional per site)                                                                           |
| inbox, insight, publications | `/*`                                                                                                 |                                               | `501` until their stage                                                                                                                                                           |

The media group arrived in v0.2.0. A site whose adapter has no `media` still answers it `501`, as in v0.1.0.

Every write carries an `expectedVersion` and a Carrel `changeId`.

- **`expectedVersion`** is opaque to Carrel, and each site decides what a version is. It should identify the item's own content, so that a write to one item never makes another look changed. dustinedwards.info uses the git blob sha of the item's own file, so only a change to that item moves it. On a save, `null` means create, and the id must be free.
- **Refusals.** A stale version is refused with `409 version-conflict` and the site's `currentVersion`. A version given for an id that does not exist is refused the same way, with a null `currentVersion`.
- **`changeId`** goes into the site's commit or row, so Carrel's authorship record and the site's history join.
- **`actor`** (v0.22.0, optional) names the person who made the write, `{ name }`, on every JSON write body; a DELETE takes `actorName`. The adapter gets it as `input.actor` and keeps it as the revision's author.
- **Fields a site does not keep.** A media library whose table has no column for `decorative`, `copyright`, `licenseUrl`, or `acquireLicenseUrl` (`keeps`) still saves the rest of an upload, import, alt, or credit write, and names what it did not save in the answer's optional `warnings` (a list of sentences).
- **Unknown fields.** A body field or query key the contract does not name is refused with `400 unknown-field` (v0.22.0).
- **First publish.** A first publish from Carrel's key is allowed (Carrel design decision 2). Carrel decides who may trigger it.
- **Deletes.** Unpublish returns an item to draft. A delete is the separate `DELETE /content/:id` of v0.3.0, below.

**Revisions.** A site keeps every revision of every item and never prunes them, least of all the live one: `revisions` lists them all and `revisionSource` opens each, so any publish can be undone and every diff can be made. A rename moves the history with the item; only a delete, or the trash emptying itself, removes it. This is the contract, and a site that caps its revisions (keeping the last 50, say) breaks it. The package cannot enforce it and conformance does not check it, so each site's own tests must.

## Errors

Every error answer is `application/problem+json` (RFC 9457, v0.17.0): `{ error, message, type, title, status, detail }`. `error` and `message` are what every earlier reader reads; `type` is this table's anchor for the code, `title` the code's fixed title, `status` the HTTP status and `detail` the message again. A version conflict adds `currentVersion`, a refused media delete `usedBy`, and an unknown field `field` (v0.22.0).

| Code                                                      | Status | Title              | When                                                                                                                  |
| --------------------------------------------------------- | ------ | ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| <a id="error-unauthorized"></a>`unauthorized`             | 401    | Unauthorized       | No key, or not the site's key. Every route, known or not, answers this to a caller without the key.                   |
| <a id="error-rate-limited"></a>`rate-limited`             | 429    | Too many requests  | The key holder, or a caller without the key from this address, spent the site's limit.                                |
| <a id="error-not-configured"></a>`not-configured`         | 503    | Not configured     | The site's key is unset or shorter than 32 characters.                                                                |
| <a id="error-unavailable"></a>`unavailable`               | 503    | Unavailable        | The rate limiter failed, so the request was refused.                                                                  |
| <a id="error-not-found"></a>`not-found`                   | 404    | Not found          | No such route, id or version.                                                                                         |
| <a id="error-method-not-allowed"></a>`method-not-allowed` | 405    | Method not allowed | The route exists, but not with this method.                                                                           |
| <a id="error-invalid"></a>`invalid`                       | 400    | Invalid request    | The body or query is outside the contract.                                                                            |
| <a id="error-too-large"></a>`too-large`                   | 413    | Too large          | The body or file is over the limit.                                                                                   |
| <a id="error-version-conflict"></a>`version-conflict`     | 409    | Version conflict   | `expectedVersion` is not what the site holds; `currentVersion` says what it does (null: no such id).                  |
| <a id="error-in-progress"></a>`in-progress`               | 409    | In progress        | A write under this change id is still running (v0.17.0, on a site with `replay`). Send it again once it has answered. |
| <a id="error-refused"></a>`refused`                       | 422    | Refused            | The site's own rules said no; the message says why.                                                                   |
| <a id="error-not-implemented"></a>`not-implemented`       | 501    | Not implemented    | The site does not offer this route, query or option; `meta.capabilities` says so beforehand.                          |
| <a id="error-unknown-field"></a>`unknown-field`           | 400    | Unknown field      | The body or query has a field the contract does not name (v0.22.0); `field` names it. Nothing ran.                    |
| <a id="error-internal"></a>`internal`                     | 500    | Internal error     | The site failed, or answered outside the contract. Logged on the site; nothing of it is passed on.                    |

<a id="gone"></a>**A removed page.** With a store, deleting or trashing a live item leaves its public path in `gone_paths`, and a site that answers `tombstoneResponse` serves `410` for it: a problem document whose `type` ends `#gone` when the request asks for JSON, a small HTML page otherwise, never cached and not indexed. Publishing at that path again, or a rename onto it, clears it. This is the public page's answer, not one of the API's errors above.

## Changes by version

Each release's changes to the contract, from v0.3.0 to now, are in [`docs/changes.md`](docs/changes.md).

## Media (v0.2.0)

Files stay in the site's own storage and are served by the site. Carrel only lists them, uploads to them and asks for deletes, so nothing about serving an image depends on Carrel.

- **Limits are the site's.** `meta.capabilities.mediaUpload` declares `maxBytes` (at most 25 MiB) and the accepted MIME `types`.
- **Checked before the site sees a byte.** The package refuses an upload in this order, and the adapter never runs for any of them:
  1. a type the site did not declare (`400 invalid`), without reading the body;
  2. a declared or actual size over `maxBytes` (`413 too-large`), reading no further than the limit;
  3. an empty file, or a file name carrying a path (`400 invalid`);
  4. bytes that are not the declared type (`400 invalid`), for the types with a signature: PNG, JPEG, GIF, WebP, AVIF, HEIC and HEIF (v0.15.0), PDF and SVG (an `<svg` element near the start, no NUL bytes). An SVG holding script, an event handler (spelled with a character reference or set by an animation too), an embedded page, a `javascript:` link or anything loaded from outside the file (a `use`, `image` or `feImage` link that is not `#id` or, for a picture, raster `data:`; a `url()` that is not `#id`; `@import`), and a PDF holding a JavaScript action, are refused too (`400 invalid`): they would run on the site that serves them. For any other type the site checks the bytes itself.
- **Upload body.** The file's own bytes, not base64 and not multipart, so a file costs its own size and no more.
- **Media ids** are the site's storage keys, with `/` between segments. A segment may not be empty, `.` or `..`, so an id is never a path out of the store.
- **Deletes are the site's reference check.** The adapter's `delete` throws `MediaInUseError(usedBy)` when anything uses the file. The package answers `422 refused` with `usedBy`, naming each use (post, title, where), and the message names them too. A delete the site could not check must be refused (`RefusedError`), never made.

Errors are `{ "error": code, "message": text }`. A refused media delete adds `usedBy`, and a version conflict adds `currentVersion`.

| Status | Code                             |
| ------ | -------------------------------- |
| 400    | `invalid`                        |
| 401    | `unauthorized`                   |
| 404    | `not-found`                      |
| 405    | `method-not-allowed`             |
| 409    | `version-conflict`               |
| 413    | `too-large`                      |
| 422    | `refused` (the site's own rules) |
| 429    | `rate-limited`                   |
| 501    | `not-implemented`                |
| 503    | `not-configured` / `unavailable` |
| 500    | `internal`                       |

The **schema hash** is the SHA-256 of every schema, as JSON Schema, plus the route table. A site and Carrel agree when their hashes match.

## The adapter

A site implements `SiteAdapter` from `src/adapter.ts`:

```ts
interface SiteAdapter {
  site: { id: string; name: string; origin: string };
  content: {
    list(query: ListQuery): Promise<ContentList>;
    get(id: string): Promise<ContentDoc | null>;
    saveDraft(id: string, input: SaveDraftInput): Promise<WriteResult>;
    publish(id: string, input: PublishInput): Promise<WriteResult>;
    unpublish(id: string, input: UnpublishInput): Promise<WriteResult>;
    revisions(id: string): Promise<Revision[] | null>;
    revisionSource(id: string, version: string): Promise<string | null>;
    delete?(id: string, input: { expectedVersion: string; changeId: string }): Promise<void>; // v0.3.0; omit and the route answers 501
    setTags?(
      id: string,
      input: { tags: string[]; expectedVersion: string; changeId: string },
    ): Promise<WriteResult>; // v0.6.0; omit and the route answers 501
    // v0.17.0, each optional (the route or option answers 501 when absent).
    publishedAtSettable?: boolean; // publish takes publishedAt
    searchFields?: SearchField[]; // the search fields the site renders
    postFields?: PostField[]; // the post fields the site renders
    filters?: ("kind" | "tag" | "author" | "published")[]; // the list filters list applies
    rename?(id: string, input: RenameInput): Promise<RenameResult>; // the old path redirects (301)
    trash?(id: string, input: { expectedVersion: string; changeId: string }): Promise<WriteResult>; // with restore and delete, or neither
    restore?(
      id: string,
      input: { expectedVersion: string; changeId: string },
    ): Promise<WriteResult>; // always a draft
  };
  renderVersion?: string; // v0.17.0: Prelum's RENDER_VERSION
  preview: { render(input: PreviewInput): Promise<string> };
  insight?: {
    // v0.16.0; omit for a site that does not count its 404s
    notFound(options: {
      days: number;
      limit: number;
      includeProbes: boolean;
    }): Promise<NotFoundRow[]>; // site-runtime's notFoundReport
  };
  mentions?: {
    // v0.5.0; omit for a site with no webmentions
    list(query: MentionListQuery): Promise<MentionList>; // items, nextCursor, counts, expiring
    decide(
      id: string,
      input: { decision: "approve" | "reject"; expectedVersion: string; changeId: string },
    ): Promise<{ status: MentionStatus; version: string; purged: boolean | null }>;
    reset?(
      id: string,
      input: { expectedVersion: string; changeId: string },
    ): Promise<{ status: MentionStatus; version: string; purged: boolean | null }>; // v0.6.0; omit and a reset answers 501
    delete(
      id: string,
      input: { expectedVersion: string; changeId: string },
    ): Promise<{ purged: boolean | null }>;
    sweep(input: { changeId: string }): Promise<{ failed: number; rejected: number }>;
  };
  media?: {
    // v0.2.0; omit for a site with no media manager
    limits: { maxBytes: number; types: string[] };
    lenses?: ("unattached" | "no-alt" | "large")[]; // v0.6.0; the lenses list answers, and with any of them it sorts
    list(query: MediaListQuery): Promise<MediaList>;
    get(id: string): Promise<MediaDetail | null>; // with usedBy, from the site's reference check
    upload(input: MediaUpload): Promise<MediaItem>; // already checked against the limits and the bytes
    delete(id: string, input: { changeId: string }): Promise<void>;
    // v0.4.0, each optional (the route answers 501 when absent). Each throws VersionConflictError,
    // NotFoundError or RefusedError, and returns the file's version after the write.
    setAlt?(
      id: string,
      input: { alt: string; expectedVersion: string; changeId: string },
    ): Promise<{ version: string }>;
    setTags?(
      id: string,
      input: { tags: string[]; expectedVersion: string; changeId: string },
    ): Promise<{ version: string }>;
    trash?(
      id: string,
      input: { expectedVersion: string; changeId: string },
    ): Promise<{ version: string }>; // with restore, or neither
    restore?(
      id: string,
      input: { expectedVersion: string; changeId: string },
    ): Promise<{ version: string }>;
    // v0.10.0, each optional, throwing and moving the version like the writes above.
    setFocus?(
      id: string,
      input: { focus: string | null; expectedVersion: string; changeId: string },
    ): Promise<{ version: string }>;
    setCaption?(
      id: string,
      input: { caption: string; expectedVersion: string; changeId: string },
    ): Promise<{ version: string }>;
    replace?(
      id: string,
      input: MediaReplace,
    ): Promise<{ item: MediaItem; sizesNeedPurge: boolean }>; // same id and address
    // v0.13.0: flags, and methods each optional (the route or query answers 501 when absent).
    usage?: boolean; // items carry usedCount; the list sorts by used
    filters?: boolean; // the list takes orientation and kind
    resize?: { maxEdge: number; quality: number }; // what uploads shrink to
    readsEmbedded?: boolean; // upload fills empty fields from IPTC and EXIF
    importFetch?: typeof fetch; // the fetch POST /media/import uses
    findByHash?(sha256: string): Promise<MediaItem | null>;
    setCredit?(
      id: string,
      input: {
        credit: string;
        license: string;
        sourceUrl: string | null;
        licenseExpires: string | null;
        expectedVersion: string;
        changeId: string;
      },
    ): Promise<{ version: string }>;
    transform?(
      id: string,
      input: {
        op: MediaTransformOp;
        asNewFile: boolean;
        expectedVersion: string;
        changeId: string;
      },
    ): Promise<{ item: MediaItem; sizesNeedPurge: boolean }>;
    history?(id: string): Promise<MediaRevision[] | null>; // with revert, or neither
    revert?(
      id: string,
      input: { to: string; expectedVersion: string; changeId: string },
    ): Promise<{ item: MediaItem; sizesNeedPurge: boolean }>;
    changes?(input: {
      since: string;
      limit: number;
    }): Promise<{ items: MediaItem[]; removed: string[]; cursor: string; more: boolean }>;
    shrink?(
      id: string,
      input: { expectedVersion: string; changeId: string },
    ): Promise<{ resized: boolean; item: MediaItem }>;
    suggest?(id: string): Promise<{ tags: string[]; alt: string | null; model: string } | null>;
  };
}
```

An adapter signals refusals by throwing these errors:

- **`VersionConflictError(currentVersion)`:** a stale `expectedVersion`.
- **`NotFoundError`:** a missing id.
- **`RefusedError(message)`:** the site's own rules said no, such as a failed render. The writer sees the message.
- **`MediaInUseError(usedBy)`:** the file is in use; the delete is refused with each use named.

The package computes diffs, and serves the source at a revision, from `revisionSource`, so a site only has to return old source. `content.delete` throws `VersionConflictError`, `NotFoundError` or `RefusedError` like the writes.

`@dustinedwards/site-api/testing` exports `memoryAdapter()`, a conforming reference adapter held in memory, media included (its reference check scans each post's source for `/media/<id>`, as dustinedwards.info's does). `memoryAdapter({ media: false })` is a site with no media manager, `memoryAdapter({ contentDelete: false })` one with no content delete, `memoryAdapter({ contentTags: false })` one that keeps no post tags through the API, `memoryAdapter({ mediaWrites: false })` a v0.2.0 media manager with no alt, tag, trash, focal point, caption or replace writes, `memoryAdapter({ mediaLenses: false })` one with no lenses and no sort, `memoryAdapter({ mentionFilters: false })` a mentions group that ignores `q` and `targetId`, `memoryAdapter({ mentions: false })` one with no webmentions, `memoryAdapter({ mentionReset: false })` a v0.5.0 mentions group with no reset, `memoryAdapter({ mediaExtras: false })` a v0.12.0 media manager (v0.13.0's other options are under Changes in v0.13.0). Its files carry a `version` that every metadata write moves. Its mentions are seeded with `adapter.receiveMention({ sourceUrl, targetId, status?, ... })`, as the site's endpoint would write them. Carrel's tests run against it.

## Carrel's side

- **`@dustinedwards/site-api/client`:** `createSiteClient({ baseUrl, key })`, a typed client. Every answer is checked against the contract.
- **`@dustinedwards/site-api/conformance`:** `runConformance({ baseUrl, key })`, which Carrel's health check runs against each live site. It checks:
  - the schema hash matches;
  - no key and a wrong key are refused;
  - the key is not served off the prefix;
  - an unknown route is refused;
  - the list answers in shape;
  - a stale write is refused;
  - on a site that offers media (v0.2.0): the upload limits are declared, the media list answers in shape, a delete of an id no site holds is refused, and an upload of a type no site accepts is refused;
  - on a site that offers media (v0.4.0): each media write is refused on the probe id (or answers 501 where the site lacks it), under Changes in v0.4.0 in [`docs/changes.md`](docs/changes.md);
  - the mentions checks of v0.5.0, listed in `docs/changes.md` under Changes in v0.5.0;
  - the media focal point, caption and replace probes of v0.10.0, listed in `docs/changes.md` under Changes in v0.10.0 (its schedule probes went with the schedule routes in v0.54.0);
  - the media credit, transform, revert, history, suggestions and import probes of v0.13.0, listed in `docs/changes.md` under Changes in v0.13.0.
  - the v0.17.0 checks, listed in `docs/changes.md` under Changes in v0.17.0.

  Every write it sends must be refused, so it never changes a conforming site. `probeMediaUpload: true` adds one real round trip: it uploads a 1x1 PNG of its own, reads it back, and deletes that file and no other. It is off by default.

## A site's own admin, and the content kit

The shared posts, media and mentions screens (Capsomer's `PostsList`, `MediaLibrary` and `MentionsList`) run in Carrel and in each site's own admin. Their server half lives here, so it changes in step with the contract.

- **`localClient(adapter)`** (from `@dustinedwards/site-api/client`) answers every method `createSiteClient` does, with the same types and the same `SiteApiError`. It hands each request straight to `createSiteApi`'s handler in process: no network and no configured key. Every route rule, version check, upload check and zod parse is the one Carrel's requests meet. A site's admin passes the same `SiteAdapter` it already mounts; its own sign-in guards the door, so no rate limit applies.
- **`@dustinedwards/site-api/admin`** is the content kit, server only (it holds the client, so the key never reaches a browser):
  - `loadPosts`, `loadMedia` and `loadMentions` turn one site's client into the plain view data a component renders, one page of 50. `readPostQuery`, `readMediaQuery` and `readMentionsQuery` read that query from the address.
  - `runPostsIntent`, `runMediaIntent` and `runMentionsIntent` run one posted intent (a form's `intent`, `ids` and, where the page knew them, `versions` in the same order), each item its own write with the version the person saw and a fresh change id. One item failing never stops the rest. Each returns an `IntentResult`: `ok`, one sentence, an outcome per item, the item that hit a version conflict, and `undo`, the inverse intent with the versions its writes made.
  - `summary(source)` counts what waits on one site (mentions waiting, posts the host has something waiting on, files with no alt text where the site answers the `no-alt` lens with a `total`, and files whose license has run out where it answers `license-expired`), for an inbox line.
  - `loadMediaChanges(source, cursor)` (v0.13.0) is what a library screen polls for files another person changed.
- **The host supplies a `ContentSource`:** the site, its client (`createSiteClient` in Carrel, `localClient` in the site), what this person `can` do (`edit`, `publish`, `deleteContent`, `deleteMedia`, `decideMentions`), `editorHref`, and optional `postIndex`, `notes`, `waiting`, `hold`, `taken` and `record` hooks. The kit refuses an intent the person may not run whatever the form says, before the site is asked anything; a post that is not a draft needs `publish` for any write.
- **Undo.** Tag add and remove undo on the items that changed, and only those. Unpublish undoes by publishing again, and only a post that has been public before (`publishedAt` set): never a first publication, which is made from the editor. A post that was only scheduled has no Undo. Duplicate undoes by deleting the copy at the version the duplicate made, only where the site offers `contentDelete` and the person may delete; otherwise the message says how to remove the copy. Media trash and restore undo each other, a tag set puts back the set it held. Approve and reject undo each other between approved and rejected. A decision on a waiting mention undoes by `reset` where the site offers it (v0.6.0), and the Undo of a reset is the decision it took back; on a site without reset it has no Undo. When the chosen mentions would need different inverses, there is no single Undo and the message says so. An Undo is a new write with its own change id and the version the action made, so if someone changed the item since, it is refused as a conflict and never retried.
- **Where the site cannot** the kit keeps Carrel's ways. Post tags go through `PUT /content/:id/tags` where the site offers `contentTags` (v0.6.0), and are rewritten in the frontmatter where it does not (a post without frontmatter is then refused). The sort goes to the site, posts and media alike, and where the answer has no `sorted` the kit sorts the page it has and says so (`page.sortedOnPage`). A media lens goes only to a site that names it. A mention search goes to the site, and where the answer has no `filtered` the kit filters the page and says so (`page.filteredOnPage`). Where the site gives a `total`, each status tab gets its count for the same search. The kind and tag filters work on the page the site sent. A media delete on a site with a trash is only from the trash.

Tested once, where it lives: `test/admin-media.test.ts`, `test/admin-mentions.test.ts` and `test/admin-posts.test.ts`, against `memoryAdapter()` through `localClient`, and once through `createSiteClient` as Carrel drives it.

## Frontmatter

`@dustinedwards/site-api/frontmatter` reads and writes a post's YAML frontmatter one top-level block at a time, with no YAML parser, so it runs in a Worker and a browser alike. The block reader and writer are Prelum's (`@drdustinedwards/site-helpers/frontmatter`, v0.24.0), re-exported here so every site and Carrel use one copy; this module adds the tags, search fields, post fields and `jsonSource`. `splitSource` and `joinSource` cut a source into `open + front + close + body` and back, byte for byte. `readKey`, `readList` and `tagsOf` read a key, a list (flow or block form) and the tags. `setBlock`, `setRawKey` and `setTags` replace one key's block (added at the end when absent; `setBlock` with no lines removes it) and return every other block, comment and unknown key as it was. The content kit's tag and duplicate writes use it.

`jsonSource(fields, { required, blankLine })` is the other format: a site that keeps a post's fields in columns hands Carrel one `key: <JSON>` line per field. `fields` names each key's kind (`text`, `list` or `flag`) in the order they are written. `write(values, body)` leaves out a value that is `undefined` and writes `null` as `null`. `read(source)` returns the keys the source has and the body, and throws `JsonSourceError` with every problem at once (`problems`): an unknown or repeated key, a line that is not `key: value`, a value of the wrong kind, a required field missing or blank. A text value may be written unquoted by hand; a list is trimmed and empty items dropped. With no front matter the whole source is the body, unless a field is required. Tested in `test/frontmatter.test.ts`.

## Development

```sh
npm install
npm run typecheck
npm test
```

CI runs the same on every push. Each `PLANT` test sends a request a guard must refuse and also checks that the adapter never ran; each `test/contract-v*.test.ts` holds an earlier contract unchanged against its fixture in `test/fixtures/`, except for the optional properties later versions add.
