import {
  type ContentSource,
  type HeldSchedule,
  type Permissions,
  type ScheduleStore,
} from "../src/admin.js";
import { localClient, type SiteClient } from "../src/client.js";
import { memoryAdapter, type MemoryAdapterOptions } from "../src/testing.js";

const OWNER: Permissions = {
  edit: true,
  publish: true,
  deleteContent: true,
  deleteMedia: true,
  decideMentions: true,
};
export const EDITOR: Permissions = {
  edit: true,
  publish: false,
  deleteContent: false,
  deleteMedia: false,
  decideMentions: false,
};
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

export function setup(options: MemoryAdapterOptions = {}, extra: Partial<ContentSource> = {}) {
  const adapter = memoryAdapter(options);
  const client = localClient(adapter, { log: () => {} });
  const records: Array<{ kind: string; ids: string[]; changeId: string }> = [];
  const source: ContentSource = {
    site: adapter.site,
    client,
    can: OWNER,
    editorHref: (id) => `/edit/${id}`,
    record: async (change) => {
      records.push(change);
    },
    log: () => {},
    ...extra,
  };
  return { adapter, client, source, records };
}

export async function post(client: SiteClient, id: string, front: string, publish = false) {
  const draft = await client.saveDraft(id, {
    source: `---\n${front}\n---\nBody of ${id}.\n`,
    expectedVersion: null,
    changeId: `c-${id}`,
  });
  return publish
    ? client.publish(id, { expectedVersion: draft.version, changeId: `p-${id}` })
    : draft;
}

export async function upload(client: SiteClient, name: string) {
  return client.media.upload({
    bytes: PNG,
    contentType: "image/png",
    filename: name,
    decorative: true,
    changeId: `u-${name.replace(/\W/g, "")}`,
  });
}

/** The schedules a host holds, in memory, as Carrel keeps them: an update carries its text. */
export function heldSchedules(): ScheduleStore & {
  held: Map<string, HeldSchedule & { source: string | null }>;
} {
  const held = new Map<string, HeldSchedule & { source: string | null }>();
  return {
    held,
    list: async () => [...held.values()],
    get: async (id) => held.get(id) ?? null,
    move: async (id, publishAt) => {
      const row = held.get(id);
      if (!row) return null;
      held.set(id, { ...row, publishAt });
      return { ...row, publishAt };
    },
    cancel: async (id) => {
      const row = held.get(id) ?? null;
      held.delete(id);
      return row;
    },
  };
}
