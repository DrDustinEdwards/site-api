// The rule every later contract keeps against an earlier one: a schema may gain optional properties
// only. Every earlier property stays, required exactly as before, and each object nested in it
// follows the same rule (Meta.capabilities is Capabilities).

import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import { z } from "zod";
import * as contract from "../src/contract.js";

export type JsonSchema = {
  properties?: Record<string, unknown>;
  required?: string[];
  [k: string]: unknown;
};

export type Contract = {
  version: string;
  schemaHash: string;
  routes: Array<Record<string, string>>;
  schemas: Record<string, JsonSchema>;
};

/**
 * The one break: v0.54.0 took scheduling out of the contract, since Carrel now holds a scheduled post and sends it at
 * its time. Each earlier contract is read without the schedule routes, their bodies, the `scheduled` status and the
 * schedule properties, and every other rule here still holds against it.
 */
const UNSCHEDULED = {
  routes: ["/content/:id/schedule"],
  schemas: ["ScheduleInput", "ScheduledUpdate", "ScheduledUpdateSummary", "ScheduleCancelQuery"],
  properties: ["publishAt", "scheduledUpdate", "scheduledUpdates"],
};

function unscheduled(node: unknown): unknown {
  if (Array.isArray(node)) return node.filter((v) => v !== "scheduled").map(unscheduled);
  if (node === null || typeof node !== "object") return node;
  return Object.fromEntries(
    Object.entries(node as Record<string, unknown>)
      .filter(([key]) => !UNSCHEDULED.properties.includes(key))
      .map(([key, value]) => [
        key,
        key === "required" && Array.isArray(value)
          ? value.filter((v) => !UNSCHEDULED.properties.includes(v as string))
          : unscheduled(value),
      ]),
  );
}

export const fixture = (version: string): Contract => {
  const raw = JSON.parse(
    readFileSync(new URL(`./fixtures/contract-v${version}.json`, import.meta.url), "utf8"),
  ) as Contract;
  return {
    ...raw,
    routes: raw.routes.filter((r) => !UNSCHEDULED.routes.includes(r.path!)),
    schemas: Object.fromEntries(
      Object.entries(raw.schemas)
        .filter(([name]) => !UNSCHEDULED.schemas.includes(name))
        .map(([name, schema]) => [name, unscheduled(schema) as JsonSchema]),
    ),
  };
};

export const changedSince =
  (earlier: Contract, later: Contract) =>
  (name: string): boolean =>
    !isDeepStrictEqual(earlier.schemas[name], later.schemas[name]);

export const now = (name: string) =>
  z.toJSONSchema((contract as unknown as Record<string, z.ZodType>)[name]!, {
    io: "input",
  }) as JsonSchema;

/**
 * `widen` names the enums a later version may extend (path, such as "MediaListQuery.sort", to exactly the values it adds
 * at the end): an enum, or an array of one, keeps every earlier value in order and gains only those.
 */
export function additiveOnly(
  before: JsonSchema,
  after: JsonSchema,
  where: string,
  widen: Record<string, readonly string[]> = {},
) {
  for (const [prop, schema] of Object.entries(before.properties ?? {})) {
    const next = after.properties?.[prop] as JsonSchema | undefined;
    const path = `${where}.${prop}`;
    expect(next, `${path} is gone`).toBeDefined();
    if (path in widen) widened(schema as JsonSchema, next!, widen[path]!, path);
    else if ((schema as JsonSchema).type === "object")
      additiveOnly(schema as JsonSchema, next!, path, widen);
    else if (
      (schema as JsonSchema).type === "array" &&
      ((schema as JsonSchema).items as JsonSchema | undefined)?.type === "object"
    ) {
      additiveOnly(
        (schema as JsonSchema).items as JsonSchema,
        next!.items as JsonSchema,
        `${path}[]`,
        widen,
      );
      const { items: _a, ...restBefore } = schema as JsonSchema;
      const { items: _b, ...restAfter } = next!;
      expect(restAfter, `${where}.${prop}`).toEqual(restBefore);
    } else expect(next, `${where}.${prop}`).toEqual(schema);
  }
  // required is a set in JSON Schema: an extended object may list it in another order.
  expect([...(after.required ?? [])].sort(), `${where} required`).toEqual(
    [...(before.required ?? [])].sort(),
  );
  const { properties: _a, required: _b, ...restBefore } = before;
  const { properties: _c, required: _d, ...restAfter } = after;
  expect(restAfter, `${where} other keywords`).toEqual(restBefore);
}

/** An enum, or an array of one, that keeps every earlier value in order and adds exactly `extra` at the end. */
export function widened(
  before: JsonSchema,
  after: JsonSchema,
  extra: readonly string[],
  where: string,
) {
  const at = (s: JsonSchema) => (s.enum ? s : (s.items as JsonSchema));
  expect(at(after).enum, `${where} values`).toEqual([...(at(before).enum as string[]), ...extra]);
  const strip = (s: JsonSchema) =>
    s.enum
      ? { ...s, enum: undefined }
      : { ...s, items: { ...(s.items as JsonSchema), enum: undefined } };
  expect(strip(after), `${where} other keywords`).toEqual(strip(before));
}

/** The properties `after` has that `before` lacks. */
export function added(before: JsonSchema, after: JsonSchema): string[] {
  return Object.keys(after.properties ?? {}).filter((p) => !(p in (before.properties ?? {})));
}

/** Asserts every route of an earlier contract is still served (the upload's answer is named now), and returns the routes it lacks. */
export function routesKept(old: Contract): string[] {
  for (const route of old.routes) {
    const expected =
      route.method === "POST" && route.path === "/media"
        ? { ...route, response: "MediaUploadResult" }
        : route;
    expect(contract.ROUTES, JSON.stringify(route)).toContainEqual(expected);
  }
  return contract.ROUTES.filter(
    (r) => !old.routes.some((o) => o.method === r.method && o.path === r.path),
  ).map((r) => `${r.method} ${r.path}`);
}

/** One test per schema: those `keep` names are identical to the earlier contract's, those in `extended` gain exactly the listed optional properties. */
export function schemasKept(
  old: Contract,
  keep: string[],
  extended: Array<[string, string[]]>,
  widen: Parameters<typeof additiveOnly>[3],
) {
  for (const name of keep) {
    it(`keeps ${name} identical`, () => {
      expect(now(name)).toEqual(old.schemas[name]);
    });
  }
  for (const [name, props] of extended) {
    it(`extends ${name} by optional properties only: ${props.join(", ") || "none of its own"}`, () => {
      additiveOnly(old.schemas[name]!, now(name), name, widen);
      expect(added(old.schemas[name]!, now(name)).sort()).toEqual(props);
    });
  }
}
