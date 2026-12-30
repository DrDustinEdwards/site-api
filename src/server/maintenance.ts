import { errorMessage } from "@dustinedwards/site-runtime/log";
import { hasContentTrash, type SiteAdapter } from "../adapter.js";
import { Timestamp } from "../contract/base.js";
import type { ContentSummary } from "../contract.js";
import { hookError, type PublishEvent, type PublishHook } from "../hooks.js";
import type { HookRetry, SiteApiStore } from "../store.js";
import { CHANGE_ROW, HOOK_BACKOFF_MINUTES, later } from "./changes.js";
import type { Log } from "./http.js";
import { DAY, TRASH_DAYS } from "./types.js";

// Each kept row is run again when due: a change a dying Worker left is finished (`resolve`), and a queued or failed
// hook is run on its own until it works or has been tried after every backoff.
export async function retryHooks(
  {
    store,
    hooks,
    log,
    resolve,
  }: {
    store: SiteApiStore | undefined;
    hooks: PublishHook[];
    log: Log;
    resolve: (row: HookRetry) => Promise<void>;
  },
  now: Date,
  limit: number,
): Promise<number> {
  if (!store) return 0;
  let retried = 0;
  try {
    for (const retry of await store.dueHookRetries(now.toISOString(), limit)) {
      if (retry.hook === CHANGE_ROW) {
        await resolve(retry);
        continue;
      }
      retried++;
      const hook = hooks.find((h) => h.name === retry.hook);
      let event: PublishEvent;
      try {
        event = JSON.parse(retry.event) as PublishEvent;
      } catch {
        // A row that cannot be read can never succeed, and left at the head it would starve every row behind it.
        log({
          siteApi: "hook-gave-up",
          hook: retry.hook,
          attempts: retry.attempts,
          error: "unreadable event",
        });
        await store.dropHookRetry(retry.id);
        continue;
      }
      const error = hook
        ? await hookError(hook, event, (unfinished) => (event = unfinished))
        : "the site no longer has this hook";
      // The change's runs (GET /hooks/recent) hold the retries too: without them a hook that failed once read as failed for good.
      if (hook && event.changeId)
        await store
          .putHookRun({
            changeId: event.changeId,
            hook: hook.name,
            ok: error === null,
            at: now.toISOString(),
          })
          .catch((e) =>
            log({ siteApi: "hook-run-not-kept", hook: hook.name, error: errorMessage(e) }),
          );
      const wait = HOOK_BACKOFF_MINUTES[retry.attempts];
      if (error === null || wait === undefined || !hook) {
        if (error !== null)
          log({ siteApi: "hook-gave-up", hook: retry.hook, attempts: retry.attempts, error });
        await store.dropHookRetry(retry.id);
      } else {
        await store.putHookRetry({
          ...retry,
          event: JSON.stringify(event),
          attempts: retry.attempts + 1,
          nextAt: later(now.getTime(), wait),
          lastError: error,
        });
      }
    }
  } catch (error) {
    log({ siteApi: "hook-retry-failed", error: String(error) });
  }
  return retried;
}

// The content trash's own end: items trashed more than TRASH_DAYS ago go for good, through the adapter's
// delete with the version listed, so one changed since is refused and left. Each on its own, like a hook retry.
export async function emptyTrash(
  { adapter, log }: { adapter: SiteAdapter; log: Log },
  now: Date,
  limit: number,
): Promise<number> {
  const { content } = adapter;
  if (!hasContentTrash(adapter)) return 0;
  const before = now.getTime() - TRASH_DAYS * DAY;
  let emptied = 0;
  try {
    // Gathered before any delete: a cursor into a list that is shrinking would skip items.
    const expired: ContentSummary[] = [];
    let cursor: string | undefined;
    do {
      const page = await content.list({
        trashed: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      for (const item of page.items) {
        // Only a contract timestamp past 30 days deletes: Date.parse reads "1 Oct" as 2001, so it is never asked alone.
        if (Timestamp.safeParse(item.trashedAt).success && Date.parse(item.trashedAt!) <= before)
          expired.push(item);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    for (const item of expired) {
      if (emptied >= limit) return emptied;
      if (!item.version) {
        log({ siteApi: "trash-empty-skipped", id: item.id, reason: "the list gives no version" });
        continue;
      }
      const changeId = `trash-expired-${item.id}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 128);
      try {
        await content.delete!(item.id, { expectedVersion: item.version, changeId });
        emptied++;
      } catch (error) {
        log({
          siteApi: "trash-empty-failed",
          id: item.id,
          error: errorMessage(error),
        });
      }
    }
  } catch (error) {
    log({ siteApi: "trash-empty-failed", error: String(error) });
  }
  return emptied;
}
