// The media library of a site whose pages are rows of one table with `published` and `draft` text (indgamers.com's
// `entries`, julieedwards.info's `sections`): the standard `media` tables, a file in use while a row's published text or
// waiting draft names its address (/media/<key>), and the network's picture limits, shrink and dated keys.

import { type MediaAdapter } from "./adapter.js";
import { type MediaUse } from "./contract.js";
import {
  PICTURE_RESIZE,
  datedKey,
  mediaLibrary,
  pictureLimits,
  type MediaBucket,
  type MediaLibraryOptions,
} from "./media-library.js";
import { d1MediaStore, type D1BatchLike } from "./media-store.js";
import type { UploadImages } from "./media-upload.js";

/**
 * The SQL condition `d1MediaStore`'s `inUse` takes for a site whose `table` holds `published` and `draft` text: true
 * while either names the file's address. Each `?` is the file's key.
 */
export function textMediaInUse(table: string): string {
  if (!/^[a-z_]+$/.test(table)) throw new Error(`textMediaInUse: ${table} is not a table name`);
  return `EXISTS (SELECT 1 FROM ${table} WHERE instr(coalesce(published, ''), '/media/' || ?) > 0 OR instr(coalesce(draft, ''), '/media/' || ?) > 0)`;
}

/** What `textMediaLibrary` takes from the site: its table, where it serves and keys files, and its own usage and suggester. */
export interface TextMediaOptions {
  /** The table whose `published` and `draft` text names the files a page uses. */
  table: string;
  /** Where the site serves a file. */
  url(key: string): string;
  /** The folder new files are keyed under (`datedKey`'s prefix), such as "uploads/". */
  prefix: string;
  /** The site's reference check (the places that use each key). */
  usage(keys?: string[]): Promise<Map<string, MediaUse[]>>;
  suggest: NonNullable<MediaLibraryOptions["suggest"]>;
}

/** `mediaLibrary` for such a site, over the standard `media` tables (`d1MediaStore`) and the Images binding. */
export function textMediaLibrary(
  env: { DB: D1BatchLike; MEDIA: MediaBucket; IMAGES: UploadImages },
  options: TextMediaOptions,
): MediaAdapter {
  return mediaLibrary({
    store: d1MediaStore(env.DB, { inUse: textMediaInUse(options.table) }),
    bucket: env.MEDIA,
    images: env.IMAGES,
    limits: pictureLimits(),
    url: options.url,
    key: datedKey(options.prefix),
    resize: PICTURE_RESIZE,
    usage: options.usage,
    suggest: options.suggest,
  });
}
