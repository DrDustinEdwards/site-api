// What the host supplies, what an intent returns, and the plumbing the posts, media and mentions halves share.

import { plural } from "@drdustinedwards/site-helpers/text";
import { SiteApiError, type SiteClient } from "../client.js";
import {
  Version,
  type Backlink,
  type ContentList,
  type ListQuery,
  type MediaUse,
} from "../contract.js";

/** A post's status as the list shows it: a draft with a publish held for it is `scheduled`. */
export type PostStatus = "draft" | "scheduled" | "published";

/** What this person may do on this site. The kit refuses an intent the person may not run, whatever the form says. */
export interface Permissions {
  /** Tag, duplicate, upload, edit alt text and tags, trash and restore. */
  edit: boolean;
  /** Change what the public sees: unpublish, republish, reschedule, cancel a schedule, make a preview link, and any write to a post that is not a draft. */
  publish: boolean;
  deleteContent: boolean;
  deleteMedia: boolean;
  decideMentions: boolean;
}

/** A host-supplied fact about one row, such as "2 AI drafts waiting" or "New draft". */
export interface RowNote {
  text: string;
  tone?: "info" | "warning";
}

/**
 * One post's schedule, which the host holds: Carrel keeps every scheduled publish and update and sends it to the site
 * at its time, so a site never holds a post the public may not see yet.
 */
export interface HeldSchedule {
  id: string;
  /** publish: a draft goes live at the time. update: a live post's waiting text replaces it then. */
  kind: "publish" | "update";
  publishAt: string;
  scheduledAt: string;
}

/** The schedules the host holds for this site (`ContentSource.schedules`). */
export interface ScheduleStore {
  /** Every schedule held for the site. */
  list(): Promise<HeldSchedule[]>;
  /** One post's schedule, with an update's waiting text (null for a publish, which sends the site's draft); null when none. */
  get(id: string): Promise<(HeldSchedule & { source: string | null }) | null>;
  /** Moves a post's schedule to a new time, keeping its text. null when nothing is scheduled. */
  move(id: string, publishAt: string): Promise<HeldSchedule | null>;
  /** Drops a post's schedule. null when nothing was scheduled. */
  cancel(id: string): Promise<HeldSchedule | null>;
}

export interface ContentSource {
  site: { id: string; name: string; origin: string };
  /** createSiteClient({ baseUrl, key }) in Carrel; localClient(adapter) in a site's own admin. */
  client: SiteClient;
  can: Permissions;
  /** Where a row's title links: Carrel's editor, or the site's own. */
  editorHref(id: string): string;
  /** Optional: where a row's scheduled update is shown, its source beside the live one. Defaults to the editor. */
  scheduleHref?(id: string): string;
  /**
   * Optional: the schedules the host holds (Carrel's). Absent: nothing is scheduled, and the list offers no
   * reschedule or cancel.
   */
  schedules?: ScheduleStore;
  /**
   * Optional: a faster list than the site's own, such as Carrel's search index. Same answer as client.list, and it
   * takes `scheduled` too: the drafts with a publish held for them (a `draft` list leaves those out).
   */
  postIndex?: {
    list(
      query: Partial<Omit<ListQuery, "status">> & { limit: number; status?: PostStatus },
    ): Promise<ContentList>;
  };
  /** Optional: notes per post id, for the rows on this page. */
  notes?(ids: string[]): Promise<Record<string, RowNote[]>>;
  /** Optional: how many posts the host has something waiting on (Carrel's AI drafts), for summary(). */
  waiting?(): Promise<number>;
  /** Optional: a host reason to leave one post alone, such as Carrel's unsaved working draft of it. null lets it go on. */
  hold?(intent: string, id: string): Promise<string | null>;
  /** Optional: true for an id the host already uses that the site does not know yet, so a copy never takes it. */
  taken?(id: string): Promise<boolean>;
  /** Optional: records who did what. Called once per item the site carried out, with the change id sent for it. */
  record?(change: { kind: string; ids: string[]; changeId: string }): Promise<void>;
  /** Where unexpected failures are logged. Defaults to console.error. */
  log?(entry: Record<string, unknown>): void;
  /**
   * Optional: the signed-in person, by display name. Every write the posts list sends carries it as `actor` (as
   * `actorName` on a DELETE), and the site keeps it as the revision's author.
   */
  actor?: { name: string };
}

/** The client with `actor` on every content write it sends, so a host passes the person once. */
export function actingClient(client: SiteClient, actor: { name: string } | undefined): SiteClient {
  if (!actor) return client;
  const name = { actorName: actor.name };
  return {
    ...client,
    saveDraft: (id, input) => client.saveDraft(id, { ...input, actor }),
    publish: (id, input) => client.publish(id, { ...input, actor }),
    unpublish: (id, input) => client.unpublish(id, { ...input, actor }),
    setTags: (id, input) => client.setTags(id, { ...input, actor }),
    rename: (id, input) => client.rename(id, { ...input, actor }),
    trash: (id, input) => client.trash(id, { ...input, actor }),
    restore: (id, input) => client.restore(id, { ...input, actor }),
    delete: (id, input) => client.delete(id, { ...input, ...name }),
    previewLinks: {
      ...client.previewLinks,
      create: (input) => client.previewLinks.create({ ...input, actor }),
      revoke: (linkId, input) => client.previewLinks.revoke(linkId, { ...input, ...name }),
    },
  };
}

/** The fields a form posts. A list (ids, versions) is an array; one value is a string. An upload's file is a Blob. */
type Fields = Record<string, string | string[]>;
export type IntentInput = FormData | Record<string, string | string[] | Blob>;

export interface Outcome {
  id: string;
  ok: boolean;
  message: string;
  usedBy?: MediaUse[];
  /** The new copy's id, after a duplicate. */
  copyId?: string;
  /** True when an upload or import matched a file already stored, which is `id`; nothing new was stored. */
  duplicate?: boolean;
  /** The version this item's write made, so the screen's next write to it (another field of the same file) sends it. */
  version?: string;
}

export interface IntentResult {
  ok: boolean;
  /** One sentence for the message region. */
  message: string;
  outcomes?: Outcome[];
  /** The inverse, as the fields to post with it, versions included. Absent when the action cannot be undone. */
  undo?: { intent: string; fields: Fields };
  /** Set when one item changed on the site since the person saw it. */
  conflict?: { id: string; currentVersion: string | null };
  /** Set instead of acting, for a step nothing can undo: what to ask, and the fields to post again with `confirm`. */
  confirm?: ConfirmRequest;
  /** Set by the posts list's `preview-link`: the link to show once, and when it stops working. */
  previewLink?: { url: string; expiresAt: string };
  /** Set by the media library's `suggest`: the model's alt text and tags for the upload form, never stored as they are. */
  suggestion?: { alt: string | null; tags: string[]; model: string };
}

/** What a one-way intent asks before it runs (Capsomer's confirm dialog with script, its confirm page without). */
export interface ConfirmRequest {
  intent: string;
  title: string;
  lead?: string;
  action: string;
  /** Typed into the dialog and posted back as `confirm`: the number of items, so the count is read. */
  typeToConfirm?: string;
  /** Every item it will change, one line each. Never shortened. */
  items: string[];
  fields: Fields;
  /**
   * On a delete or a trash where the site lists backlinks: each post about to go that other posts link to, and
   * those posts, so the dialog warns with the list before the person confirms. Absent: nothing links to them.
   */
  backlinks?: Array<{ id: string; linkedFrom: Backlink[] }>;
}

/** The most items one intent acts on, as the site's own bulk route allows. */
const MAX_INTENT_ITEMS = 100;
export const PER_PAGE = 50;

export function fieldOf(input: IntentInput, name: string): Array<string | Blob> {
  if (input instanceof FormData) return input.getAll(name) as Array<string | Blob>;
  const value = input[name];
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

export function texts(input: IntentInput, name: string): string[] {
  return fieldOf(input, name).filter((v): v is string => typeof v === "string");
}

export function text(input: IntentInput, name: string): string {
  return texts(input, name)[0] ?? "";
}

/**
 * Asks before a step nothing can undo, unless the form already carries the answer: `confirm` equal to
 * the number of items, which the person typed. null means go on.
 */
export function askFirst(
  input: IntentInput,
  ask: Omit<ConfirmRequest, "typeToConfirm">,
): IntentResult | null {
  const count = String(ask.items.length);
  if (text(input, "confirm").trim() === count) return null;
  return { ok: false, message: ask.title, confirm: { ...ask, typeToConfirm: count } };
}

export function refused(message: string): IntentResult {
  return { ok: false, message };
}

export function changeId(): string {
  return crypto.randomUUID();
}

/**
 * Cancels the schedule the host holds for a post whose write on the site has already succeeded. A cancel that fails
 * is said in the outcome, not made the whole item's failure: the write stands and its Undo with it.
 */
export async function dropSchedule(source: ContentSource, id: string): Promise<string> {
  try {
    await source.schedules!.cancel(id);
    return "";
  } catch (error) {
    logOf(source)({ contentKit: "schedule-cancel-failed", id, error: String(error) });
    return " Its held schedule could not be canceled; cancel it from the schedule.";
  }
}

function logOf(source: ContentSource) {
  return (entry: Record<string, unknown>) =>
    source.log ? source.log(entry) : console.error(JSON.stringify(entry));
}

/** Records one done item. A record that cannot be written is said in the outcome, never hidden. */
export async function recordDone(
  source: ContentSource,
  kind: string,
  id: string,
  change: string,
): Promise<string> {
  if (!source.record) return "";
  try {
    await source.record({ kind, ids: [id], changeId: change });
    return "";
  } catch (error) {
    logOf(source)({
      contentKit: "record-failed",
      kind,
      id,
      changeId: change,
      error: String(error),
    });
    return " The record of it could not be saved.";
  }
}

/**
 * The ids and their versions, as the form sent them: `ids` and, when the person saw them, `versions`
 * in the same order, or each one's own `version:<id>` field (a form with no script cannot line a list
 * of versions up with the boxes ticked, so each box's version is posted under its id). Unique, each shaped as the site could hold it; anything else is reported, not sent.
 */
export function targetsOf(
  input: IntentInput,
  shape: { safeParse(v: unknown): { success: boolean } },
): {
  targets: Array<{ id: string; version: string | null; status: string | null }>;
  invalid: string[];
} {
  const ids = texts(input, "ids");
  const versions = texts(input, "versions");
  const statuses = texts(input, "statuses");
  const targets: Array<{ id: string; version: string | null; status: string | null }> = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  ids.forEach((id, i) => {
    if (seen.has(id)) return;
    seen.add(id);
    const version = versions[i] ?? text(input, `version:${id}`);
    if (!shape.safeParse(id).success || (version !== "" && !Version.safeParse(version).success))
      invalid.push(id || "(no id)");
    else
      targets.push({ id, version: version === "" ? null : version, status: statuses[i] || null });
  });
  return { targets, invalid };
}

export function checkCount(total: number, noun: string): IntentResult | null {
  if (total === 0) return refused(`Choose at least one ${noun}.`);
  if (total > MAX_INTENT_ITEMS) return refused(`At most ${MAX_INTENT_ITEMS} ${noun}s at a time.`);
  return null;
}

/** The message for a whole run: what was done, and how many were left as they were. */
export function summarize(outcomes: Outcome[], done: string, noun: string): string {
  const ok = outcomes.filter((o) => o.ok).length;
  const left = outcomes.length - ok;
  if (left === 0) return `${done} ${plural(ok, noun)}.`;
  if (ok === 0)
    return `Nothing was changed: ${plural(left, noun)} left as ${left === 1 ? "it was" : "they were"}.`;
  return `${done} ${plural(ok, noun)}; ${left} left as ${left === 1 ? "it was" : "they were"}.`;
}

export function result(
  outcomes: Outcome[],
  message: string,
  extra: Partial<IntentResult> = {},
): IntentResult {
  return { ok: outcomes.length > 0 && outcomes.every((o) => o.ok), message, outcomes, ...extra };
}

/** The result of a run whose first outcome says it; `conflict` and `undo` go on only when set. */
export function firstResult(
  outcomes: Outcome[],
  conflict?: IntentResult["conflict"],
  undo?: IntentResult["undo"],
): IntentResult {
  return result(outcomes, outcomes[0]!.message, {
    ...(conflict ? { conflict } : {}),
    ...(undo ? { undo } : {}),
  });
}

/** Adds a failed bulk outcome to `all`, and returns the run's conflict: the first stale version, else the one it had. */
export function addFailure(
  all: Outcome[],
  outcome: {
    id: string;
    error?: string;
    message: string;
    currentVersion?: string | null;
    usedBy?: MediaUse[];
  },
  conflict: IntentResult["conflict"] | undefined,
): IntentResult["conflict"] | undefined {
  all.push({
    id: outcome.id,
    ok: false,
    message: failedFileMessage(outcome),
    ...(outcome.usedBy && outcome.usedBy.length > 0 ? { usedBy: outcome.usedBy } : {}),
  });
  return outcome.error === "version-conflict" && !conflict
    ? { id: outcome.id, currentVersion: outcome.currentVersion ?? null }
    : conflict;
}

/** A failed bulk outcome's message: a stale version reads as a file that changed. */
function failedFileMessage(outcome: { error?: string; message: string }): string {
  return outcome.error === "version-conflict"
    ? "This file changed on the site since the page loaded. It was left as it was."
    : outcome.message;
}

/**
 * A 404 from the site, as null, and a 400 too: every caller looks up an id a person typed or followed, and an id the
 * site's own rules call invalid is, to that person, no such item. Anything else is the caller's to handle.
 */
export async function orNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof SiteApiError && (error.status === 404 || error.status === 400))
      return null;
    throw error;
  }
}

export class Conflict extends Error {
  constructor(readonly currentVersion: string | null) {
    super("conflict");
  }
}

/** What went wrong for one item, said plainly. Anything unexpected is logged and reported, never dropped. */
export function failure(
  source: ContentSource,
  id: string,
  error: unknown,
  noun: string,
): Outcome & { currentVersion?: string | null } {
  if (error instanceof Conflict) {
    return {
      id,
      ok: false,
      message: `This ${noun} changed on the site since the page loaded. It was left as it was.`,
      currentVersion: error.currentVersion,
    };
  }
  if (error instanceof SiteApiError) {
    if (error.body?.error === "version-conflict") {
      return {
        id,
        ok: false,
        message: `This ${noun} changed on the site since the page loaded. It was left as it was.`,
        currentVersion: error.body.currentVersion ?? null,
      };
    }
    if (error.status === 404)
      return {
        id,
        ok: false,
        message: `The site does not have this ${noun}. It may have been deleted.`,
      };
    if (error.status === 501) return { id, ok: false, message: "This site does not offer that." };
    if (error.body?.error === "refused")
      return {
        id,
        ok: false,
        message: error.body.message,
        ...(error.body.usedBy ? { usedBy: error.body.usedBy } : {}),
      };
  }
  logOf(source)({
    contentKit: "item-failed",
    id,
    error:
      error instanceof SiteApiError
        ? `site ${error.status} ${error.body?.error ?? ""}`
        : String(error),
  });
  // A refusal (below 500) changed nothing. A failure or no answer in time may have come after the write landed.
  return {
    id,
    ok: false,
    message:
      error instanceof SiteApiError && error.status < 500
        ? `The site did not accept this change. The ${noun} was left as it was.`
        : `The site did not confirm this change, so the ${noun} may or may not have changed. Reload to check.`,
  };
}

/** Runs each item in order. One failing never stops the rest; the first conflict is named on the result. */
export async function eachItem<T extends { id: string }>(
  source: ContentSource,
  items: T[],
  noun: string,
  run: (item: T) => Promise<Outcome>,
): Promise<{ outcomes: Outcome[]; conflict?: { id: string; currentVersion: string | null } }> {
  const outcomes: Outcome[] = [];
  let conflict: { id: string; currentVersion: string | null } | undefined;
  for (const item of items) {
    try {
      outcomes.push(await run(item));
    } catch (error) {
      const { currentVersion, ...outcome } = failure(source, item.id, error, noun);
      if (currentVersion !== undefined && !conflict) conflict = { id: item.id, currentVersion };
      outcomes.push(outcome);
    }
  }
  return { outcomes, ...(conflict ? { conflict } : {}) };
}

export function absolute(origin: string, url: string): string {
  return url.startsWith("/") ? `${origin.replace(/\/+$/, "")}${url}` : url;
}

export const NOT_YOURS: Record<keyof Permissions, string> = {
  edit: "You may not change posts on this site.",
  publish: "Changing what the public sees is not yours to do on this site.",
  deleteContent: "Deleting a post is the Owner's step.",
  deleteMedia: "Deleting a file for good is the Owner's step.",
  decideMentions: "Deciding mentions is not yours to do on this site.",
};
