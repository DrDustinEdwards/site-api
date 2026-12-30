// Publish hooks: what a site runs when a Carrel request changes a public page. A hook never decides anything: the write has already happened, so a hook that fails is logged and the
// write stands.

import { errorMessage } from "@dustinedwards/site-runtime/log";
import type { ContentStatus } from "./contract.js";
import { siteApiLog } from "./log.js";

/**
 * publish: the item went live (a first publish, or a publish again). update: a live
 * item's page changed (a save, a publish of new text, or a tag change). unpublish: it left the site.
 * delete: it was deleted. Also trash and restore (to and from the content trash), rename (a move to a new id, its
 * old path redirecting).
 */
export type PublishAction =
  | "publish"
  | "update"
  | "unpublish"
  | "delete"
  | "trash"
  | "restore"
  | "rename";

export interface PublishEvent {
  action: PublishAction;
  id: string;
  /** The item's public path, such as /blog/some-post. */
  path: string;
  /** The site's origin and the path: the page that changed. */
  url: string;
  changeId: string | null;
  /** The request that made the change; absent for a hook's retry. */
  request?: Request;
  /** The item's status before the write and after it (after a delete, absent). */
  previousStatus?: ContentStatus;
  status?: ContentStatus;
  /** On a rename of an item that was ever published: its old path, which now redirects, and that page's address. */
  previousPath?: string;
  previousUrl?: string;
  /** On a retry of the webmention hook: the sends still owed, and nothing else runs. */
  unsent?: Array<{ source: string; target: string }>;
}

/** Thrown by a hook that did part of its work: the retry runs `event`, which names what is left, not the whole event again. */
export class UnfinishedHook extends Error {
  constructor(
    message: string,
    readonly event: PublishEvent,
  ) {
    super(message);
    this.name = "UnfinishedHook";
  }
}

export interface PublishHook {
  /** Names the hook in the log, and in the store's retries. */
  name: string;
  /**
   * The actions the hook hears. Absent: the ones that change a public page, as before (PAGE_ACTIONS): a publish,
   * a live item's update, an unpublish, and a delete, trash or rename of a live item.
   */
  on?: readonly PublishAction[];
  /** May return a promise. Throwing, or resolving to false, is a failure: logged, never answered, and the write stands. */
  run(event: PublishEvent): unknown;
}

/** What a hook with no `on` hears, each only when it changed a public page. */
export const PAGE_ACTIONS: readonly PublishAction[] = [
  "publish",
  "update",
  "unpublish",
  "delete",
  "trash",
  "rename",
];

/** Whether a hook hears the event: one it names, or with no `on`, a page action that changed a public page. */
export function hears(hook: PublishHook, event: PublishEvent): boolean {
  if (hook.on) return hook.on.includes(event.action);
  if (!PAGE_ACTIONS.includes(event.action)) return false;
  const live =
    event.action === "publish" || event.action === "update" ? event.status : event.previousStatus;
  // An event that does not say (a site's own runHooks call) is taken as a page change.
  return live === undefined || live === "published";
}

/** Runs one hook: null when it worked, else why it failed. `unfinished` is told the event an UnfinishedHook left for the retry. */
export async function hookError(
  hook: PublishHook,
  event: PublishEvent,
  unfinished?: (event: PublishEvent) => void,
): Promise<string | null> {
  try {
    return (await hook.run(event)) === false ? "the hook reported a failure" : null;
  } catch (thrown) {
    if (thrown instanceof UnfinishedHook) unfinished?.(thrown.event);
    return errorMessage(thrown);
  }
}

/**
 * Runs every hook that hears the event at once, and logs each one that fails. Never throws. `failed` is told
 * each failure and the event to run again, so the package keeps it for a retry where the site has a store.
 */
export async function runHooks(
  hooks: readonly PublishHook[],
  event: PublishEvent,
  log: (entry: Record<string, unknown>) => void,
  failed?: (hook: PublishHook, error: string, left: PublishEvent) => Promise<void>,
  ran?: (hook: PublishHook, ok: boolean) => Promise<void>,
): Promise<void> {
  const { request: _r, ...logged } = event;
  await Promise.all(
    hooks
      .filter((hook) => hears(hook, event))
      .map(async (hook) => {
        let left = event;
        const error = await hookError(hook, event, (unfinished) => (left = unfinished));
        await ran?.(hook, error === null).catch((e) =>
          log({ siteApi: "hook-run-not-kept", hook: hook.name, error: String(e) }),
        );
        if (error === null) return;
        log({ siteApi: "hook-failed", hook: hook.name, ...logged, error });
        await failed?.(hook, error, left).catch((e) =>
          log({ siteApi: "hook-retry-failed", hook: hook.name, error: String(e) }),
        );
      }),
  );
}

/** The shape of Prelum's `submitIndexNow` (`@drdustinedwards/site-helpers/indexnow`), which the site passes in. */
export type SubmitIndexNow = (input: {
  origin: string;
  key: string;
  urls: string[];
  /** Prelum's report of each engine's answer when none took the ping (older Prelum versions ignore it). */
  log?: (entry: Record<string, unknown>) => void;
}) => Promise<boolean>;

/**
 * The IndexNow hook: tells search engines the changed page, through Prelum's `submitIndexNow`. The site passes the
 * function in, so this package carries no copy of it and no dependency on Prelum. A request on another origin (a
 * preview, localhost) sends nothing and is not a failure; a retry has no request, so it always sends. Prelum resolves
 * false when the engines refuse or cannot be reached, which the hook runner logs.
 */
export function indexNowHook(options: {
  submit: SubmitIndexNow;
  key: string;
  origin: string;
}): PublishHook {
  return {
    name: "indexnow",
    run: (event) => {
      // A preview is not a failure: it has nothing to tell.
      if (event.request && new URL(event.request.url).origin !== options.origin) return true;
      return options.submit({
        origin: options.origin,
        key: options.key,
        // A rename's old address now redirects: the engines hear both.
        urls: event.previousUrl ? [event.url, event.previousUrl] : [event.url],
        // So a failed ping names the engine and the status it answered, not only "the hook reported a failure".
        log: (entry) => siteApiLog({ siteApi: "indexnow-refused", url: event.url, ...entry }),
      });
    },
  };
}
