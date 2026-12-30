// The upload step: the parts a mistake in would ship silently. A location, a serial
// number or an owner's name left in a photo is published with it, and a clean that broke a file's offsets or checksums
// would store a picture no browser opens; a HEIC must reach the site as a JPEG of the size it asked for, named in words.
//
// The fixtures are real files, 64x48, written by Pillow 13 and pillow-heif 1.8 (x265) with fake metadata: EXIF with
// orientation 6, an artist, a copyright, a camera, a serial number, an owner, a MakerNote, a date and GPS; an sRGB ICC
// profile (not in the HEIC); XMP with a GPS latitude, a serial number, dc:creator and a license address. photo.jpg also
// carries IPTC (a credit line, a copyright notice, a city, a contact email) and a second picture after its EOI with its
// own "GPS", as a phone's MPF image does. Each cleaned file was checked to decode in ImageMagick 6 and Pillow 13 with its
// orientation, profile and credit.

import { crc32, deflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { toArrayBuffer } from "../src/media-kit.js";
import {
  fileNameFor,
  prepareUpload,
  readEmbedded,
  stripMetadata,
  type UploadImages,
} from "../src/media-upload.js";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const latin = (b: Uint8Array) => Buffer.from(b).toString("latin1");

/** Each fixture, its type, and what must stay beside the picture: its ICC profile, or the HEIC's (which has none) codec setup. */
const FILES = [
  ["photo.jpg", "image/jpeg", "ICC_PROFILE"],
  ["photo.png", "image/png", "iCCP"],
  ["photo.webp", "image/webp", "ICCP"],
  ["photo.avif", "image/avif", "prof"],
  ["phone.heic", "image/heic", "hvcC"],
] as const;

/** What no stored original may carry: the location, the camera, its serial number, its owner, its MakerNote, the date, IPTC's city and contact. */
const PRIVATE = [
  "GPS",
  "ExampleCam",
  "SN-SAMPLE",
  "Sample Owner",
  "SAMPLEMAKERNOTE",
  "2026:05:01",
  "Sample City",
  "sample@example.com",
];

describe("fileNameFor", () => {
  it("names the extension by the stored type, keeps a right spelling, and cuts a long stem, never the extension", () => {
    expect(fileNameFor("IMG_0001.HEIC", "image/jpeg", "a red barn")).toBe("red-barn.jpg");
    expect(fileNameFor("photo.jpeg", "image/jpeg", "")).toBe("photo.jpeg");
    expect(fileNameFor("photo.png", "image/png", "")).toBe("photo.png");
    expect(fileNameFor("notes.pdf", "application/pdf", "")).toBe("notes.pdf");
    const long = fileNameFor(`${"n".repeat(300)}.png`, "image/png", "");
    expect(long).toHaveLength(200);
    expect(long.endsWith(".png")).toBe(true);
  });
});

describe("IPTC text", () => {
  // A JPEG of a start, one Photoshop segment holding an IPTC By-line and Credit, and an end.
  const jpegWithIptc = (credit: Buffer) => {
    const dataset = (n: number, value: Buffer) =>
      Buffer.concat([Buffer.from([0x1c, 2, n, value.length >> 8, value.length & 255]), value]);
    const iim = Buffer.concat([dataset(80, Buffer.from("Ada")), dataset(110, credit)]);
    const resource = Buffer.concat([
      Buffer.from("8BIM"),
      Buffer.from([0x04, 0x04, 0, 0]),
      Buffer.from([0, 0, iim.length >> 8, iim.length & 255]),
      iim,
    ]);
    const data = Buffer.concat([Buffer.from("Photoshop 3.0\0"), resource]);
    const length = data.length + 2;
    return new Uint8Array(
      Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xed, length >> 8, length & 255]),
        data,
        Buffer.from([0xff, 0xd9]),
      ]),
    );
  };

  it("reads UTF-8, and Latin-1 where the bytes are not UTF-8 (no mojibake for a Latin-1 writer)", () => {
    expect(
      readEmbedded(jpegWithIptc(Buffer.from("Zoë Ångström", "utf8")), "image/jpeg").credit,
    ).toBe("Zoë Ångström");
    expect(
      readEmbedded(jpegWithIptc(Buffer.from("Zoë Ångström", "latin1")), "image/jpeg").credit,
    ).toBe("Zoë Ångström");
  });
});

describe("stripMetadata on a file it cannot walk", () => {
  it("hands the bytes back as they came and says so in the log, with the type and reason only", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Bytes whose reading throws, standing for a block the cleaner cannot walk.
    const broken = new Proxy(new Uint8Array(8), {
      get(target, key) {
        if (key === "length" || key === "subarray") throw new Error("cannot walk this block");
        return Reflect.get(target, key) as unknown;
      },
    });
    expect(stripMetadata(broken, "image/jpeg")).toBe(broken);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("media_strip_unreadable");
    expect(lines[0]).toContain("image/jpeg");
    expect(lines[0]).toContain("cannot walk this block");
  });

  it("says so in the log when a cut-off JPEG or PNG cannot be cleaned and keeps its private fields", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Each file is cut inside its metadata: no scan and no IEND follows, and the location is still in the bytes.
    for (const [name, type] of [
      ["photo.jpg", "image/jpeg"],
      ["photo.png", "image/png"],
    ] as const) {
      const whole = fixture(name);
      const cut = whole.subarray(0, latin(whole).indexOf("GPS") + 40);
      expect(stripMetadata(cut, type), name).toBe(cut);
    }
    const lines = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("the JPEG has no scan");
    expect(lines[1]).toContain("the PNG does not reach its IEND");
  });
});

describe("stripMetadata", () => {
  it("takes every private field out of a real JPEG, PNG, WebP, AVIF and HEIC, keeping orientation, the color profile and the credit", () => {
    for (const [name, type, kept] of FILES) {
      const file = fixture(name);
      expect(PRIVATE.filter((p) => latin(file).includes(p)).length, name).toBeGreaterThan(3);
      const out = stripMetadata(file, type);
      expect(
        PRIVATE.filter((p) => latin(out).includes(p)),
        name,
      ).toEqual([]);
      // Orientation 6 (big-endian, as Pillow writes it; a HEIF's is its irot box, which the clean never touches), the
      // profile and who made it stay.
      expect(latin(out), name).toContain(
        type === "image/avif" || type === "image/heic" ? "irot" : "\x01\x12\0\x03\0\0\0\x01\0\x06",
      );
      expect(latin(out), name).toContain(kept);
      expect(readEmbedded(out, type), name).toMatchObject({
        credit: expect.stringContaining("Ada Example"),
        licenseUrl: "https://example.com/license",
      });
      // A clean file is left as it is, and the input is never written to.
      expect(stripMetadata(out, type), name).toBe(out);
      expect(latin(file)).toContain("GPS");
    }

    // A HEIF's items keep their offsets: the clean is in place.
    for (const [name, type] of [
      ["photo.avif", "image/avif"],
      ["phone.heic", "image/heic"],
    ] as const)
      expect(stripMetadata(fixture(name), type).length, name).toBe(fixture(name).length);
    // Every PNG chunk's CRC is right, and the WebP's RIFF size is its length.
    const png = stripMetadata(fixture("photo.png"), "image/png");
    for (let at = 8; at < png.length;) {
      const length = new DataView(png.buffer).getUint32(at);
      expect(new DataView(png.buffer).getUint32(at + 8 + length)).toBe(
        crc32(png.subarray(at + 4, at + 8 + length)),
      );
      at += 12 + length;
    }
    const webp = stripMetadata(fixture("photo.webp"), "image/webp");
    expect(new DataView(webp.buffer).getUint32(4, true)).toBe(webp.length - 8);
    // The JPEG ends at its first picture's EOI.
    const jpeg = stripMetadata(fixture("photo.jpg"), "image/jpeg");
    expect([...jpeg.subarray(-2)]).toEqual([0xff, 0xd9]);
  });
});

describe("readEmbedded", () => {
  it(
    "reads XMP, then IPTC, then EXIF: the credit line, the copyright notice, the license address and the date taken",
    { timeout: 5000 },
    () => {
      expect(readEmbedded(fixture("photo.jpg"), "image/jpeg")).toEqual({
        credit: "Ada Example / Sample Agency",
        license: "(c) 2026 Sample Agency",
        copyright: "(c) 2026 Sample Agency",
        licenseUrl: "https://example.com/license",
        takenAt: "2026-05-01T10:20:30",
      });
      // A hostile packet with thousands of openings and no closing tag is read in linear time, not once per opening.
      const hostile = `<x:xmpmeta>${"<dc:creator><rdf:li>".repeat(60_000)}</x:xmpmeta>`;
      const png = (text: string) => {
        const data = Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\0\0\0\0"), Buffer.from(text)]);
        const head = Buffer.alloc(8);
        head.writeUInt32BE(data.length);
        head.write("iTXt", 4, "latin1");
        return new Uint8Array(
          Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            head,
            data,
            Buffer.alloc(4),
          ]),
        );
      };
      // Nor does one property holding half a million "<" with no ">", or a HEIF location table of thousands of items each
      // naming 65,535 extents of zero-width fields (the old loops took tens of seconds on each).
      const tags = `<x:xmpmeta><dc:creator><rdf:li>${"<".repeat(300_000)}</rdf:li></dc:creator></x:xmpmeta>`;
      const box = (type: string, ...parts: Buffer[]) => {
        const body = Buffer.concat(parts);
        const head = Buffer.alloc(8);
        head.writeUInt32BE(8 + body.length);
        head.write(type, 4, "latin1");
        return Buffer.concat([head, body]);
      };
      const count = Buffer.from([20_000 >> 8, 20_000 & 255]);
      const item = Buffer.from([0, 1, 0, 0, 0xff, 0xff]);
      const heif = new Uint8Array(
        box(
          "meta",
          Buffer.alloc(4),
          box(
            "iinf",
            Buffer.from([0, 0, 0, 0, 0, 1]),
            box("infe", Buffer.from([2, 0, 0, 0, 0, 1, 0, 0]), Buffer.from("Exif\0")),
          ),
          box("iloc", Buffer.alloc(6), count, ...Array.from({ length: 20_000 }, () => item)),
        ),
      );
      // Hostile input must finish: the test's own timeout (5 s) is the guard, not a wall-clock assertion.
      expect(readEmbedded(png(hostile), "image/png")).toEqual({});
      expect(readEmbedded(png(tags), "image/png")).toEqual({ credit: "<".repeat(300) });
      expect(readEmbedded(heif, "image/heic")).toEqual({});
      // A date the contract refuses (month 13, February 30) is dropped: stored, it failed the upload and every list.
      const dated = (date: string) =>
        png(`<x:xmpmeta><exif:DateTimeOriginal>${date}</exif:DateTimeOriginal></x:xmpmeta>`);
      for (const bad of ["2026-13-01T10:00:00", "2026-02-30T10:00:00"])
        expect(readEmbedded(dated(bad), "image/png"), bad).toEqual({});
      expect(readEmbedded(dated("2026-02-28T10:00:00"), "image/png")).toEqual({
        takenAt: "2026-02-28T10:00:00",
      });
    },
  );
});

describe("prepareUpload", () => {
  it("stores a real HEIC as a JPEG, shrunk to the site's longest edge, cleaned, and named from its alt", async () => {
    const ihdr = new Uint8Array(13);
    ihdr.set([0, 0, 0, 1, 0, 0, 0, 1, 8, 6]);
    const chunk = (type: string, data: Uint8Array) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(data.length);
      head.write(type, 4, "latin1");
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "latin1"), data])));
      return Buffer.concat([head, data, crc]);
    };
    const pixel = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(new Uint8Array([4, 0x12, 0xab, 0xcd, 0xff]))),
      chunk("IEND", new Uint8Array()),
    ]);
    const transforms: object[] = [];
    const outputs: string[] = [];
    let call = 0;
    const output = async ({ format }: { format: string }) => {
      outputs.push(format);
      // The binding's JPEG is a real one that still carries everything private, which the real binding drops on conversion
      // and the clean must drop on a JPEG it did not re-encode. The placeholder's WebP is any bytes here; the pixel is RGBA
      // under the Paeth filter, which predicts zero.
      const out =
        format === "image/png"
          ? new Uint8Array(pixel)
          : format === "image/webp"
            ? new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")
            : fixture("photo.jpg");
      return { response: () => new Response(toArrayBuffer(out)) };
    };
    const images: UploadImages = {
      info: async () =>
        [
          { width: 6000, height: 4000 },
          { width: 3000, height: 2000 },
        ][call++] ?? {},
      input: () => ({
        output,
        transform: (options) => {
          transforms.push(options);
          return { output };
        },
      }),
    };
    const heic = fixture("phone.heic");
    const upload = {
      bytes: heic,
      contentType: "image/heic",
      filename: "IMG_0001.HEIC",
      alt: "The Paluxy River at dusk, from the bridge",
      changeId: "c-1",
      resize: true,
    };
    const prepared = await prepareUpload(images, upload, {
      resize: { maxEdge: 3000, quality: 85 },
    });
    expect(prepared).toMatchObject({
      contentType: "image/jpeg",
      filename: "paluxy-river-at-dusk-from-the-bridge.jpg",
      converted: true,
      width: 3000,
      height: 2000,
      resizedFrom: { width: 6000, height: 4000 },
    });
    // What the real HEIC said about itself is read before the conversion drops it.
    expect(prepared.embedded).toMatchObject({
      credit: "Ada Example",
      copyright: "(c) 2026 Ada Example",
      takenAt: "2026-05-01T10:20:30",
      licenseUrl: "https://example.com/license",
    });
    expect(prepared).toMatchObject({
      placeholder: `data:image/webp;base64,${btoa("RIFF\0\0\0\0WEBPVP8 ")}`,
      color: "#12abcd",
      stripped: true,
    });
    expect(transforms).toEqual([
      { width: 3000, height: 3000, fit: "scale-down" },
      { width: 16, height: 16, fit: "scale-down", blur: 2 },
      { width: 1, height: 1, fit: "squeeze" },
    ]);
    expect(outputs).toEqual(["image/jpeg", "image/jpeg", "image/webp", "image/png"]);
    expect(PRIVATE.filter((p) => latin(prepared.original!).includes(p))).toEqual([]);
    expect(prepared.sha256).not.toBe(prepared.uploadSha256);

    // A decorative upload keeps a camera's name, with the stored type's extension; a person's own name is kept.
    const named = async (filename: string, alt: string) =>
      (await prepareUpload(images, { ...upload, filename, alt, resize: false })).filename;
    call = 1;
    expect(await named("IMG_0001.HEIC", "")).toBe("IMG_0001.jpg");
    expect(
      await named("Screenshot 2026-10-31 at 10.22.33 AM.heic", "A bar chart of uploads by month"),
    ).toBe("bar-chart-of-uploads-by-month.jpg");
    expect(await named("Paluxy tracks.heic", "Dinosaur tracks in the riverbed")).toBe(
      "Paluxy tracks.jpg",
    );
  });
});
