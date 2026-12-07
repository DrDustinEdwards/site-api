// The IndexNow hook hands Prelum's submit a log, so a ping no engine takes names what each engine answered.
import { expect, it, vi } from "vitest";
import { indexNowHook, type PublishEvent } from "../src/hooks.js";

const event = {
  action: "publish",
  id: "post",
  path: "/post",
  url: "https://example.com/post",
  previousUrl: null,
  changeId: "c1",
  status: "published",
  previousStatus: "draft",
} as unknown as PublishEvent;

it("a refused ping logs one indexnow-refused line with each engine's answer", async () => {
  const lines: string[] = [];
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  try {
    const hook = indexNowHook({
      origin: "https://example.com",
      key: "k",
      submit: async ({ log }) => {
        log?.({ urls: 1, attempts: [{ endpoint: "https://yandex.com/indexnow", status: 429 }] });
        return false;
      },
    });
    expect(await hook.run(event)).toBe(false);
  } finally {
    vi.restoreAllMocks();
  }
  const line = lines.find((l) => l.includes("site_api_indexnow-refused"));
  expect(line, lines.join("\n")).toBeTruthy();
  expect(line).toMatch(/429/);
  expect(line).toMatch(/https:\/\/example\.com\/post/);
});
