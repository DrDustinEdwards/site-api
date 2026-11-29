// SQLite (what D1 is) through a D1-shaped shim, for the package's own D1 tables; batch runs in one transaction.

import { DatabaseSync } from "node:sqlite";
import type { D1BatchLike } from "../src/media-store.js";

type Bound = { sql: string; values: unknown[] };

export function d1(migration: string): D1BatchLike & { db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  db.exec(migration);
  const statement = (sql: string, values: unknown[] = []) => ({
    bound: { sql, values } as Bound,
    bind: (...next: unknown[]) => statement(sql, next),
    first: async <T>() => (db.prepare(sql).get(...(values as never[])) ?? null) as T | null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(values as never[])) as T[] }),
    run: async () => db.prepare(sql).run(...(values as never[])),
  });
  return {
    db,
    prepare: (sql: string) => statement(sql),
    batch: async (statements) => {
      db.exec("BEGIN");
      try {
        const out = statements.map((s) => {
          const { sql, values } = (s as unknown as { bound: Bound }).bound;
          return { results: db.prepare(sql).all(...(values as never[])) };
        });
        db.exec("COMMIT");
        return out;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
