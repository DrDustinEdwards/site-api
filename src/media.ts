// The upload checks the package makes before a site sees a byte: the declared type must be
// one the site accepts, the body may not exceed the site's limit (read no further than that), and
// the bytes must look like the declared type where the type has a signature. The site's own checks
// (measuring an image, its storage) come after these, never instead of them.

import { readCappedBytes } from "@dustinedwards/site-runtime/body";
import { mediaType } from "@dustinedwards/site-runtime/http";

import {
  MAX_ALT_CHARS,
  type MediaItem,
  type MediaKind,
  type MediaOrientation,
  type MediaTransformOp,
  type MediaUploadLimits,
} from "./contract.js";
import { discard, guardedFetch, OutboundRefusal } from "./outbound.js";

type UploadRefusal = { code: "invalid" | "too-large"; message: string };

/**
 * Reads the body up to `limits.maxBytes` and stops: a declared or actual size over the limit is
 * refused without buffering the rest.
 */
export async function readUpload(
  request: { headers: Headers; body: ReadableStream<Uint8Array> | null },
  limits: MediaUploadLimits,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; refusal: UploadRefusal }> {
  const tooLarge: UploadRefusal = {
    code: "too-large",
    message: `The file is larger than this site accepts (${limits.maxBytes} bytes).`,
  };
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limits.maxBytes) return { ok: false, refusal: tooLarge };
  if (!request.body)
    return {
      ok: false,
      refusal: { code: "invalid", message: "The upload is empty." },
    };

  const bytes = await readCappedBytes(request, limits.maxBytes);
  if (bytes === null) return { ok: false, refusal: tooLarge };
  if (bytes.byteLength === 0)
    return {
      ok: false,
      refusal: { code: "invalid", message: "The upload is empty." },
    };
  return { ok: true, bytes };
}

export const ascii = (bytes: Uint8Array, from: number, length: number) =>
  String.fromCharCode(...bytes.subarray(from, from + length));

/**
 * The signature each known type's bytes must carry. A type with no entry here is the site's to
 * check; the package cannot tell what it should look like.
 */
const SIGNATURES: Record<string, (b: Uint8Array) => boolean> = {
  "image/png": (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v),
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/gif": (b) => ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a",
  "image/webp": (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP",
  "image/avif": (b) => ascii(b, 4, 4) === "ftyp" && /avi[fs]/.test(ascii(b, 8, 24)),
  // An ISO media file whose major or compatible brands name HEVC pictures (HEIC) or any HEIF picture (mif1, msf1).
  "image/heic": (b) => ascii(b, 4, 4) === "ftyp" && /he(i[cxms]|v[cx])/.test(ascii(b, 8, 24)),
  "image/heif": (b) =>
    ascii(b, 4, 4) === "ftyp" && /he(i[cxms]|v[cx])|m[is]f1/.test(ascii(b, 8, 24)),
  "application/pdf": (b) => ascii(b, 0, 5) === "%PDF-",
  // An MP3 opens with an ID3 tag or an MPEG audio frame (sync bits, then a layer other than the reserved 00).
  "audio/mpeg": (b) =>
    ascii(b, 0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0),
  "audio/mp4": (b) => ascii(b, 4, 4) === "ftyp",
  // Text, so no magic number: no NUL byte in the head, and an <svg element near the start.
  "image/svg+xml": (b) => {
    const head = new TextDecoder().decode(b.subarray(0, 4096));
    return !head.includes("\u0000") && /^﻿?\s*</.test(head) && /<svg[\s>]/i.test(head);
  },
};

/**
 * Content that runs when a site serves the file from its own origin: script, event handlers, embedded documents,
 * javascript: links and anything loaded from outside the file in an SVG, and JavaScript actions in a PDF. Such a file is refused rather than cleaned, since the
 * package does not rewrite what an editor uploads. A heuristic on the decoded bytes: the PDF test does not see a name
 * written with `#xx` escapes or an action inside a compressed object stream, so it is a guard for an editor's mistake,
 * not a scanner for hostile files (a site that serves uploads from its own origin sets a CSP on them as well).
 */
/** Character references decoded, so a name or a scheme spelled with one reads as it does once parsed; `<` stays text. */
const decodeRefs = (text: string) =>
  text.replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (whole, hex: string, dec: string) => {
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code === 0x3c || code > 0x10ffff ? whole : String.fromCodePoint(code);
  });

const RASTER_DATA = /^data:image\/(?:png|jpe?g|gif|webp|avif)[;,]/i;
/** An element that loads what its link names, whole, with attribute values that may hold `>`. */
const LOADING_TAG = /<(?:[^\s/>:]+:)?(use|image|feImage)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const LINK = /\b(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/** A `use`, `image` or `feImage` that loads anything but a part of this file or, for a picture, raster data held in it. */
function loadsFromOutside(text: string): boolean {
  for (const tag of text.matchAll(LOADING_TAG)) {
    const picture = tag[1]!.toLowerCase() !== "use";
    for (const link of tag[0].matchAll(LINK)) {
      const target = (link[1] ?? link[2] ?? "").trim();
      if (!target.startsWith("#") && !(picture && RASTER_DATA.test(target))) return true;
    }
  }
  return false;
}

const ACTIVE: Record<string, (b: Uint8Array) => boolean> = {
  "image/svg+xml": (b) => {
    const raw = new TextDecoder().decode(b);
    const text = decodeRefs(raw);
    // A browser drops tab, LF and CR from a URL, so java<TAB>script: is a script link; that strip is for the scheme only.
    const url = text.replace(/[\t\n\r]/g, "");
    return (
      // An ESC byte or a declared encoding other than UTF-8 lets ISO-2022-JP hide a keyword from the patterns below.
      text.includes("\u001b") ||
      // An element name may carry any namespace prefix, a stylesheet instruction can build script (XSLT), a DTD may add markup or a handler the file never spells out, and
      // a link or animation value may hide a scheme in an entity.
      /<(?:[^\s/>:]+:)?(?:script|foreignObject|iframe|embed|object)\b|[\s/"']on[a-z]+\s*=|<!(?:ENTITY|ATTLIST|ELEMENT)|<\?xml-stylesheet|XSL\/Transform|<\?xml[^>]*encoding\s*=\s*["'](?!utf-8["'])/i.test(
        text,
      ) ||
      /javascript:/i.test(url) ||
      /\b(?:xlink:)?(?:href|values|to|from|by)\s*=\s*(?:"[^"]*&|'[^']*&)/i.test(raw) ||
      // An animation may set a handler or a link after the file loads.
      /\battributeName\s*=\s*["']\s*(?:on|(?:xlink:)?href\b)/i.test(text) ||
      // Nothing is loaded from outside the file: no element, style rule or import that names another file or address.
      loadsFromOutside(url) ||
      /url\((?!\s*["']?\s*#)|@import\b/i.test(url)
    );
  },
  "application/pdf": (b) => /\/(JS|JavaScript)\b/.test(new TextDecoder().decode(b)),
};

/**
 * Refuses a type the site does not accept, and bytes that are not what the type claims. Every signature reads the first
 * 12 bytes at most, except the ISO media brands (32) and SVG, so a site that streams a large file checks its head alone.
 */
export function checkUpload(
  contentType: string,
  bytes: Uint8Array | null,
  limits: MediaUploadLimits,
): UploadRefusal | null {
  const types = limits.types.map((t) => t.toLowerCase());
  if (!types.includes(contentType)) {
    return {
      code: "invalid",
      message: `This site does not accept ${contentType || "a file with no type"}. It accepts ${types.join(", ")}.`,
    };
  }
  if (bytes) {
    const signed = SIGNATURES[contentType];
    if (signed && !signed(bytes))
      return {
        code: "invalid",
        message: `The file is not a ${contentType}: its bytes do not match the type it was sent as.`,
      };
    if (ACTIVE[contentType]?.(bytes))
      return {
        code: "invalid",
        message: `The ${contentType} file holds script, an embedded page, or a file loaded from elsewhere, which would run on the site. Export it without them.`,
      };
  }
  return null;
}

// ---------- the media library's ideas

/** Alt text that names a kind of file rather than what it shows. */
const EMPTY_ALT = new Set([
  "image",
  "img",
  "photo",
  "picture",
  "pic",
  "graphic",
  "screenshot",
  "untitled",
  "alt",
  "alt text",
  "placeholder",
  "figure",
]);

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * Why an alt text cannot be stored, or null: an alt write needs alt or an explicit
 * decorative choice, never both; and an alt is at most MAX_ALT_CHARS, and is not the file's name, an address, or a word
 * such as "image" or "photo". An upload or an import passes `required: false`: a picture may be stored with no
 * alt so that one can be written for it afterward, and the missing alt is refused where the picture is placed on a page
 * (`placementAltRefusal`).
 */
export function altRefusal(
  alt: string | undefined,
  decorative: boolean,
  filename: string | null,
  required = true,
): string | null {
  const text = (alt ?? "").trim();
  if (decorative)
    return text
      ? "A decorative picture has no alt text: send the alt text or mark it decorative, not both."
      : null;
  if (!text)
    return required
      ? "Say what the picture shows in its alt text, or mark it decorative if it adds nothing a reader would miss."
      : null;
  if (text.length > MAX_ALT_CHARS)
    return `Alt text is at most ${MAX_ALT_CHARS} characters; put the rest in the caption.`;
  const said = words(text);
  const stem = filename ? words(filename.replace(/\.[^.]+$/, "")) : "";
  if (
    /^(?:https?:\/\/|www\.)\S*$/i.test(text) ||
    /^\S+\.(?:jpe?g|png|webp|avif|gif|svg|heic|heif)$/i.test(text) ||
    said === stem ||
    EMPTY_ALT.has(said)
  ) {
    return 'Alt text says what the picture shows, not its file name, its address or a word such as "image".';
  }
  return null;
}

/**
 * A library file's rights as Prelum's ImageObject takes them (pageImage and imageObject: `creditText`, `copyrightNotice`,
 * `license`, `acquireLicensePage`), each only where the file has it, so a figure shows the stored credit and a
 * page's ImageObject carries it. `license` is the license page, else the license itself where it is an address.
 */
export function imageRights(
  item: Pick<MediaItem, "credit" | "license" | "copyright" | "licenseUrl" | "acquireLicenseUrl">,
): {
  creditText?: string;
  copyrightNotice?: string;
  license?: string;
  acquireLicensePage?: string;
} {
  const license =
    item.licenseUrl || (/^https?:\/\//i.test(item.license ?? "") ? item.license : undefined);
  return {
    ...(item.credit ? { creditText: item.credit } : {}),
    ...(item.copyright ? { copyrightNotice: item.copyright } : {}),
    ...(license ? { license } : {}),
    ...(item.acquireLicenseUrl ? { acquireLicensePage: item.acquireLicenseUrl } : {}),
  };
}

/** What a file is, from its type, for the list's `kind` filter: image, video and audio by their type, everything else a document. */
export function kindOf(contentType: string): MediaKind {
  const top = mediaType(contentType).split("/")[0];
  return top === "image" || top === "video" || top === "audio" ? top : "document";
}

/**
 * Which way a picture lies, for the list's `orientation` filter: square when its edges differ by at most 1% of the longer,
 * so a 4000x3990 photo is square. null for a file with no size.
 */
export function orientationOf(
  width: number | null,
  height: number | null,
): MediaOrientation | null {
  if (!width || !height) return null;
  if (Math.abs(width - height) <= Math.max(width, height) / 100) return "square";
  return width > height ? "landscape" : "portrait";
}

/** True when a transform swaps a picture's width and height. */
export function turnsSize(op: MediaTransformOp): boolean {
  return op === "rotate-90" || op === "rotate-270";
}

/**
 * Where a focal point lands after a transform, so a site moves it with the picture rather than clearing it. rotate-90 is a
 * quarter turn clockwise: the top left corner goes to the top right. In focusOf's spelling, or null for none.
 */
export function transformFocus(focus: string | null, op: MediaTransformOp): string | null {
  const parsed = focus === null ? null : /^([\d.]+)x([\d.]+)$/.exec(focus);
  if (!parsed) return null;
  const [x, y] = [Number(parsed[1]), Number(parsed[2])];
  const moved: Record<MediaTransformOp, [number, number]> = {
    "rotate-90": [1 - y, x],
    "rotate-180": [1 - x, 1 - y],
    "rotate-270": [y, 1 - x],
    "flip-h": [1 - x, y],
    "flip-v": [x, 1 - y],
  };
  const spell = (n: number) => String(Math.round(n * 1000) / 1000);
  return `${spell(moved[op][0])}x${spell(moved[op][1])}`;
}

/** How long an import waits for the other site, and how many redirects it follows. */
const IMPORT_TIMEOUT_MS = 15_000;
const IMPORT_REDIRECTS = 3;

/**
 * Fetches an import through the package's one outbound guard (./outbound.ts): https on the default port, never a
 * local name or a private address, DNS answers included, each of at most three redirects checked as the first was.
 * Throws OutboundRefusal with words for the person; the response is the final one, unread, with its address.
 */
export async function fetchImport(
  doFetch: typeof fetch,
  raw: string,
): Promise<{ response: Response; address: string }> {
  let found: { response: Response; url: string };
  try {
    found = await guardedFetch(
      doFetch,
      raw,
      {
        signal: AbortSignal.timeout(IMPORT_TIMEOUT_MS),
        headers: { accept: "*/*" },
      },
      { maxRedirects: IMPORT_REDIRECTS },
    );
  } catch (error) {
    if (error instanceof OutboundRefusal) throw error;
    throw new OutboundRefusal("The other site did not answer.");
  }
  const { response, url } = found;
  if (!response.ok) {
    await discard(response);
    throw new OutboundRefusal(`The other site answered ${response.status}.`);
  }
  return { response, address: url };
}
