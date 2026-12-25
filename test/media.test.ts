// The media group: the round trip through the client, and the plants. Each plant is a
// request that must be refused; where the package refuses it, the test also checks that the
// adapter never ran, so a refusal cannot come from the site's own code by accident.

import { describe, expect, it, vi } from "vitest";
import { SiteApiError } from "../src/client.js";
import { checkUpload } from "../src/index.js";
import { memoryAdapter } from "../src/testing.js";
import { KEY, ORIGIN, req, site, siteWithClient } from "./helpers.js";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);

function spied(options: Parameters<typeof memoryAdapter>[0] = {}) {
  const adapter = memoryAdapter(options);
  const calls = vi.fn();
  const media = adapter.media!;
  for (const name of ["list", "get", "upload", "delete"] as const) {
    const fn = media[name] as (...a: unknown[]) => unknown;
    (media as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      calls(name);
      return fn(...args);
    };
  }
  return { adapter, calls };
}

const client = siteWithClient;

function upload(
  bytes: Uint8Array,
  type: string,
  filename = "photo.png",
  headers: Record<string, string> = {},
) {
  return req(
    `/api/carrel/v1/media?filename=${encodeURIComponent(filename)}&alt=A%20test%20picture&changeId=c1`,
    {
      method: "POST",
      body: new Blob([bytes as Uint8Array<ArrayBuffer>]),
      headers: { "content-type": type, ...headers },
    },
  );
}

describe("media round trip", () => {
  it("uploads, lists, searches, reads and deletes a file through the client", async () => {
    const { client: c, adapter } = client();
    const item = await c.media.upload({
      bytes: PNG,
      contentType: "image/png",
      filename: "Paluxy River.png",
      alt: "The river",
      changeId: "c1",
    });
    expect(item).toMatchObject({
      url: `/media/${item.id}`,
      filename: "Paluxy River.png",
      contentType: "image/png",
      bytes: PNG.byteLength,
      alt: "The river",
      deletable: true,
    });
    expect(adapter.mediaStore.get(item.id)?.bytes).toEqual(PNG);

    await c.media.upload({
      bytes: JPEG,
      contentType: "image/jpeg",
      filename: "tracks.jpg",
      alt: "A test picture",
      changeId: "c2",
    });
    expect((await c.media.list()).items.map((i) => i.filename)).toEqual([
      "tracks.jpg",
      "Paluxy River.png",
    ]);
    expect((await c.media.list({ q: "river" })).items.map((i) => i.id)).toEqual([item.id]);
    expect(await c.media.list({ limit: 1 })).toMatchObject({
      items: [{ filename: "tracks.jpg" }],
      nextCursor: "1",
    });

    expect(await c.media.get(item.id)).toMatchObject({
      id: item.id,
      usedBy: [],
    });
    expect(await c.media.delete(item.id, "c3")).toEqual({
      id: item.id,
      deleted: true,
      changeId: "c3",
    });
    expect(adapter.deleted).toEqual([item.id]);
    await expect(c.media.get(item.id)).rejects.toMatchObject({ status: 404 });
  });

  it("strips a type's parameters and accepts the site's type in any case", async () => {
    const { api } = site();
    const response = await api.handle(upload(PNG, "Image/PNG; charset=binary"));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ contentType: "image/png" });
  });
});

describe("PLANT: deleting a file a post uses", () => {
  it("is refused with the post named, and deletes once the post stops using it", async () => {
    const { client: c, adapter } = client();
    const item = await c.media.upload({
      bytes: PNG,
      contentType: "image/png",
      filename: "cover.png",
      alt: "A test picture",
      changeId: "c1",
    });
    const saved = await adapter.content.saveDraft("river-post", {
      source: `---\ntitle: The river\n---\nIntro.\n\n![The river](${item.url})\n`,
      expectedVersion: null,
      changeId: "c2",
    });

    expect(await c.media.get(item.id)).toMatchObject({
      usedBy: [
        {
          type: "post",
          id: "river-post",
          title: "The river",
          detail: "line 6",
        },
      ],
    });
    const refused = await c.media.delete(item.id, "c3").catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SiteApiError);
    const error = refused as SiteApiError;
    expect(error.status).toBe(422);
    expect(error.body).toMatchObject({
      error: "refused",
      usedBy: [{ id: "river-post", title: "The river" }],
    });
    expect(error.body!.message).toContain("The river (line 6)");
    expect(adapter.mediaStore.has(item.id)).toBe(true);
    expect(adapter.deleted).toEqual([]);

    await adapter.content.saveDraft("river-post", {
      source: "---\ntitle: The river\n---\nIntro.\n",
      expectedVersion: saved.version,
      changeId: "c4",
    });
    expect(await c.media.delete(item.id, { changeId: "c5" })).toMatchObject({
      deleted: true,
      changeId: "c5",
    });
  });

  it("names every post that uses it", async () => {
    const { client: c, adapter } = client();
    const item = await c.media.upload({
      bytes: PNG,
      contentType: "image/png",
      filename: "shared.png",
      alt: "A test picture",
      changeId: "c1",
    });
    for (const id of ["one", "two"])
      await adapter.content.saveDraft(id, {
        source: `# Post ${id}\n\n![](${item.url})\n`,
        expectedVersion: null,
        changeId: `s-${id}`,
      });
    const error = (await c.media.delete(item.id, "c2").catch((e: unknown) => e)) as SiteApiError;
    expect(error.body?.usedBy?.map((u) => u.id)).toEqual(["one", "two"]);
  });
});

describe("PLANT: an upload the site does not accept", () => {
  it("refuses a file over the site's limit, and never hands it to the site", async () => {
    const { adapter, calls } = spied({
      media: { maxBytes: 100, types: ["image/png"] },
    });
    const { api } = site(adapter);
    const big = new Uint8Array(101);
    big.set(PNG.subarray(0, 8));
    const response = await api.handle(upload(big, "image/png"));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "too-large" });
    expect(calls).not.toHaveBeenCalled();
    expect(adapter.mediaStore.size).toBe(0);
  });

  it("refuses a file that declares a length over the limit, before reading it", async () => {
    const { adapter, calls } = spied({
      media: { maxBytes: 100, types: ["image/png"] },
    });
    const { api } = site(adapter);
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1;
          controller.enqueue(PNG);
          controller.close();
        },
        // No read-ahead: a pull happens only when someone reads.
      },
      { highWaterMark: 0 },
    );
    const request = new Request(
      `${ORIGIN}/api/carrel/v1/media?filename=a.png&alt=A%20test%20picture&changeId=c1`,
      {
        method: "POST",
        body,
        headers: {
          authorization: `Bearer ${KEY}`,
          "content-type": "image/png",
          "content-length": "1000000",
        },
        duplex: "half",
      } as RequestInit,
    );
    const response = await api.handle(request);
    expect(response.status).toBe(413);
    expect(pulled).toBe(0);
    expect(calls).not.toHaveBeenCalled();
  });

  it("refuses a type the site did not declare, and never hands it to the site", async () => {
    const { adapter, calls } = spied({
      media: { maxBytes: 1000, types: ["image/png"] },
    });
    const { api } = site(adapter);
    for (const [type, bytes] of [
      ["text/html", new TextEncoder().encode("<script>alert(1)</script>")],
      ["image/svg+xml", new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")],
      ["image/jpeg", JPEG],
      ["", PNG],
    ] as const) {
      const response = await api.handle(upload(bytes, type));
      expect(response.status, type).toBe(400);
      expect(await response.json(), type).toMatchObject({ error: "invalid" });
    }
    expect(calls).not.toHaveBeenCalled();
  });

  it("refuses bytes that are not the type they were sent as", async () => {
    const { adapter, calls } = spied();
    const { api } = site(adapter);
    for (const [type, bytes] of [
      ["image/png", JPEG],
      ["image/jpeg", PNG],
      ["image/png", new TextEncoder().encode("<html>not an image</html>")],
      ["image/svg+xml", new TextEncoder().encode("plain text, no svg element")],
      ["image/gif", PNG],
      ["image/webp", PNG],
    ] as const) {
      const response = await api.handle(upload(bytes, type));
      expect(response.status, `${type} carrying other bytes`).toBe(400);
      expect((await response.json()).message).toContain("do not match");
    }
    expect(calls).not.toHaveBeenCalled();

    // Audio a site streams is checked by its head alone, through the same table.
    const head = (...parts: (string | number[])[]) =>
      Uint8Array.from(
        parts.flatMap((p) => (typeof p === "string" ? Array.from(new TextEncoder().encode(p)) : p)),
      );
    const audio = [
      ["audio/mpeg", head("ID3", [4, 0, 0, 0, 0, 0, 0])],
      ["audio/mpeg", head([0xff, 0xfb, 0x90, 0x64])],
      ["audio/mp4", head([0, 0, 0, 0x20], "ftypM4A ")],
    ] as const;
    const limits = { maxBytes: 1024, types: audio.map(([type]) => type) };
    const page = new TextEncoder().encode("<html><script>alert(1)</script>");
    for (const [type, bytes] of audio) {
      expect(checkUpload(type, bytes, limits), type).toBeNull();
      expect(checkUpload(type, page, limits)?.message, type).toContain("do not match");
      expect(checkUpload(type, PNG, limits)?.message, type).toContain("do not match");
    }
    expect(checkUpload("audio/mpeg", head([0xff, 0xf1, 0x50, 0x80]), limits)).not.toBeNull();
  });

  it("refuses an SVG that would run script on the site, and keeps a plain one", async () => {
    const { adapter, calls } = spied();
    const { api } = site(adapter);
    for (const svg of [
      '<svg onload="alert(1)"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect onclick="x()"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><text>x</text></a></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="&#106;avascript:alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><a xlink:href="java&#x0A;script:alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="java\tscript:alert(1)"/></svg>',
      '<svg\tonload="document.title=1" xmlns="http://www.w3.org/2000/svg"/>',
      '<!DOCTYPE svg [<!ENTITY s "&#60;script>x&#60;/script>">]><svg xmlns="http://www.w3.org/2000/svg">&s;</svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><ж:script xmlns:ж="http://www.w3.org/2000/svg">x</ж:script></svg>',
      '<!DOCTYPE svg [<!ATTLIST svg onload CDATA "x">]><svg xmlns="http://www.w3.org/2000/svg"/>',
      '<?xml version="1.0" encoding="iso-2022-jp"?><svg xmlns="http://www.w3.org/2000/svg"><sc\x1b(Jript>x</script></svg>',
      '<?xml-stylesheet type="text/xsl" href="#s"?><svg xmlns="http://www.w3.org/2000/svg"/>',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><iframe src="/x"/></foreignObject></svg>',
    ]) {
      const response = await api.handle(
        upload(new TextEncoder().encode(svg), "image/svg+xml", "x.svg"),
      );
      expect(response.status, svg).toBe(400);
      expect((await response.json()).message, svg).toContain("holds script");
    }
    expect(calls).not.toHaveBeenCalled();
    const plain =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><a href="#top"><rect width="10" height="10"/></a></svg>';
    expect(
      (await api.handle(upload(new TextEncoder().encode(plain), "image/svg+xml", "x.svg"))).status,
    ).toBe(201);
  });

  it("refuses an SVG whose handler is spelled with a reference or set by an animation, or that loads from outside itself", () => {
    const limits = { maxBytes: 1 << 20, types: ["image/svg+xml"] };
    const check = (body: string) =>
      checkUpload(
        "image/svg+xml",
        new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`),
        limits,
      );
    for (const body of [
      '<rect on&#108;oad="x()"/>',
      '<rect on&#x6c;oad="x()"/>',
      '<rect><set attributeName="onmouseover" to="x()"/></rect>',
      '<a><animate attributeName="href" values="#a;#b"/></a>',
      "<a><set attributeName='xlink:href' to='#a'/></a>",
      '<use href="data:image/svg+xml;base64,PHN2Zy8+#a"/>',
      '<use xlink:href="https://example.com/a.svg#a"/>',
      '<use data-note=">" href="/other.svg#a"/>',
      '<image href="https://example.com/a.png"/>',
      '<image href="data:image/svg+xml;base64,PHN2Zy8+"/>',
      '<filter><feImage href="//example.com/a.png"/></filter>',
      "<style>@import 'https://example.com/a.css';</style>",
      '<style>rect{fill:url("https://example.com/a.svg#g")}</style>',
      '<rect fill="url(data:image/png;base64,AAAA)"/>',
    ]) {
      expect(check(body)?.message, body).toContain("loaded from elsewhere");
    }
    // What an ordinary drawing does: its own parts by id, a picture held in the file, and a moving shape.
    for (const body of [
      '<defs><linearGradient id="g"/><path id="p" d="M0 0"/></defs><use href="#p" fill="url(#g)"/>',
      "<use xlink:href='#p'/><rect style=\"fill:url('#g')\" clip-path=\"url( #c )\"/>",
      '<image href="data:image/png;base64,iVBORw0KGgo="/>',
      '<circle r="5"><animate attributeName="cx" values="1;5;1" dur="3s"/></circle>',
      '<a href="https://example.com/">&#169; 2027 &lt;Branch&gt; &#60;b&#62;</a>',
      "<text>Press on = off</text>",
    ]) {
      expect(check(body), body).toBeNull();
    }
  });

  it("refuses an empty file, and a file name carrying a path", async () => {
    const { adapter, calls } = spied();
    const { api } = site(adapter);
    expect((await api.handle(upload(new Uint8Array(0), "image/png"))).status).toBe(400);
    for (const name of ["../evil.png", "dir/evil.png", "dir\\evil.png"]) {
      expect((await api.handle(upload(PNG, "image/png", name))).status, name).toBe(400);
    }
    expect(calls).not.toHaveBeenCalled();
  });
});

describe("PLANT: a media id that climbs out", () => {
  for (const id of ["../secret", "a/../../b", "/etc/passwd", "a//b", ".hidden", "%00"]) {
    it(`refuses ${JSON.stringify(id)} for get and delete, before the site sees it`, async () => {
      const { adapter, calls } = spied();
      const { api } = site(adapter);
      const path = `/api/carrel/v1/media/${encodeURIComponent(id)}`;
      expect((await api.handle(req(path))).status).toBe(400);
      expect((await api.handle(req(`${path}?changeId=c1`, { method: "DELETE" }))).status).toBe(400);
      expect(calls).not.toHaveBeenCalled();
    });
  }

  it("refuses a delete with no changeId", async () => {
    const { adapter, calls } = spied();
    const { api } = site(adapter);
    expect(
      (await api.handle(req("/api/carrel/v1/media/uploads%2F1-a.png", { method: "DELETE" })))
        .status,
    ).toBe(400);
    expect(calls).not.toHaveBeenCalled();
  });
});

describe("PLANT: a site answering outside the media contract", () => {
  it("is reported as a site failure, and its answer is never passed on", async () => {
    const adapter = memoryAdapter();
    adapter.media!.list = async () =>
      ({
        items: [{ id: "../x", url: "javascript:alert(1)" }],
        nextCursor: null,
      }) as never;
    const { api, logs } = site(adapter);
    const response = await api.handle(req("/api/carrel/v1/media"));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      error: "internal",
      message: "The site answered outside the contract.",
    });
    expect(logs).toContainEqual(expect.objectContaining({ siteApi: "contract-breach" }));
  });
});
