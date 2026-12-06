// d1MediaStore's optional columns: a site on the older `media` table runs MEDIA_LIBRARY_RIGHTS_SQL and opts in with `keeps`.

import { expect, it } from "vitest";
import { d1MediaStore, MEDIA_LIBRARY_RIGHTS_SQL, MEDIA_LIBRARY_SQL } from "../src/media-store.js";
import { d1 } from "./d1.js";

const record = {
  key: "uploads/a.png",
  rev: 0,
  filename: "a.png",
  contentType: "image/png",
  bytes: 4,
  width: 1,
  height: 1,
  sha256: "ab",
  alt: "",
  caption: "",
  tags: [],
  focus: null,
  credit: "",
  license: "",
  sourceUrl: null,
  licenseExpires: null,
  takenAt: null,
  uploadedAt: "2026-12-06T00:00:00.000Z",
  trashedAt: null,
  placeholder: null,
  color: null,
};

/** The table as sites created it before the flag and the rights columns. */
const OLD_SQL = MEDIA_LIBRARY_SQL.replace(
  /,\n {2}decorative INTEGER[\s\S]*?acquire_license_url TEXT\n\);/,
  "\n);",
);

it("keeps decorative and the rights fields through a write and a read", async () => {
  const store = d1MediaStore(d1(MEDIA_LIBRARY_SQL), { keeps: { decorative: true, rights: true } });
  await store.insert({
    ...record,
    decorative: true,
    copyright: "(c) A",
    licenseUrl: "https://x.test/l",
  });
  expect(await store.record(record.key)).toMatchObject({
    decorative: true,
    copyright: "(c) A",
    licenseUrl: "https://x.test/l",
    acquireLicenseUrl: null,
  });
  const write = await store.writeAtRev(
    record.key,
    { decorative: false, acquireLicenseUrl: "https://x.test/buy" },
    0,
  );
  expect(write).toMatchObject({
    ok: true,
    record: { decorative: false, acquireLicenseUrl: "https://x.test/buy" },
  });
});

it("drops the optional fields where the store does not keep them", async () => {
  const store = d1MediaStore(d1(MEDIA_LIBRARY_SQL));
  await store.insert({ ...record, decorative: true, copyright: "(c) A" });
  const read = await store.record(record.key);
  expect(read).not.toHaveProperty("decorative");
  expect(read).not.toHaveProperty("copyright");
});

it("moves an older table to the new columns without losing a row", async () => {
  expect(OLD_SQL).not.toContain("decorative");
  const db = d1(OLD_SQL);
  await d1MediaStore(db).insert(record);
  db.db.exec(MEDIA_LIBRARY_RIGHTS_SQL);
  const store = d1MediaStore(db, { keeps: { decorative: true, rights: true } });
  expect(await store.record(record.key)).toMatchObject({ decorative: false, copyright: "" });
});
