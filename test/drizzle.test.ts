// Each Drizzle mirror (src/drizzle.ts) against the SQL that creates its table, with site-runtime's ./drizzle-check:
// columns, types, NOT NULL, defaults, keys and indexes, so a change to the SQL without its mirror fails here.

import { assertMirror } from "@dustinedwards/site-runtime/drizzle-check";
import { getTableName } from "drizzle-orm";
import { it } from "vitest";
import * as mirrors from "../src/drizzle.js";
import { MEDIA_LIBRARY_RIGHTS_SQL, MEDIA_LIBRARY_SQL } from "../src/media-store.js";
import { SITE_API_STORE_SQL } from "../src/store.js";

const { media, mediaWithRights, mediaRevisions, mediaChanges, ...store } = mirrors;

it.each(
  [
    ...[media, mediaRevisions, mediaChanges].map((table) => [table, MEDIA_LIBRARY_SQL] as const),
    [mediaWithRights, MEDIA_LIBRARY_SQL + MEDIA_LIBRARY_RIGHTS_SQL] as const,
    ...Object.values(store).map((table) => [table, SITE_API_STORE_SQL] as const),
  ].map(([table, sql]) => [getTableName(table), table, sql] as const),
)("the mirror of %s matches its SQL", (_name, table, sql) => assertMirror(table, sql));
