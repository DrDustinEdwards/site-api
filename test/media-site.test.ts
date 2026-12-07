// textMediaInUse: a file is in use while a row's published text or waiting draft names its address.

import { expect, it } from "vitest";
import { d1MediaStore, MEDIA_LIBRARY_SQL } from "../src/media-store.js";
import { textMediaInUse } from "../src/media-site.js";
import { d1 } from "./d1.js";

const KEY = "uploads/2026/12/a.png";

function site(table: string) {
  const db = d1(
    `${MEDIA_LIBRARY_SQL}\nCREATE TABLE ${table} (id TEXT PRIMARY KEY, published TEXT, draft TEXT);`,
  );
  const store = d1MediaStore(db, { inUse: textMediaInUse(table) });
  db.db.exec(
    `INSERT INTO media (key, filename, content_type, bytes, sha256, uploaded_at) VALUES ('${KEY}', 'a.png', 'image/png', 4, 'ab', '2026-12-07T00:00:00.000Z')`,
  );
  return { db, store };
}

it("refuses a delete while the published text names the file, then allows it", async () => {
  const { db, store } = site("entries");
  db.db.exec(`INSERT INTO entries VALUES ('a', 'see /media/${KEY}', NULL)`);
  expect(await store.remove(KEY, 0)).toBe("in-use");
  db.db.exec("UPDATE entries SET published = 'nothing'");
  expect(await store.remove(KEY, 0)).toBe("removed");
});

it("counts a waiting draft, and a row with no published text", async () => {
  const { db, store } = site("sections");
  db.db.exec(`INSERT INTO sections VALUES ('a', NULL, 'draft /media/${KEY}')`);
  expect(await store.remove(KEY, 0)).toBe("in-use");
});

it("takes only a plain table name", () => {
  expect(() => textMediaInUse("entries; DROP TABLE media")).toThrow(/not a table name/);
});
