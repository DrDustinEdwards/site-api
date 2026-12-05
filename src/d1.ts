// The parts of a D1 binding the package uses, so a site passes its binding straight in. Exported from
// `@dustinedwards/site-api/store`.

/** The part of a D1 prepared statement this uses, so a site passes its binding straight in. */
export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

/** The part of a D1 database binding this uses. */
export interface D1Like {
  prepare(sql: string): D1StatementLike;
}
