import { mapConcurrent } from "../llm/concurrency.js";
import {
  type BlobListItem,
  type ConditionalBlobClient,
  DEFAULT_CACHE_MAX_AGE_SECONDS,
  readCurrent,
} from "./blob.js";
import {
  CONTENT_CACHE_SECONDS,
  CONTENT_MANIFEST_KEY,
  CONTENT_PREFIX,
  type ContentManifest,
  contentType,
  sha256,
} from "./contentSync.js";

/**
 * Copies the whole content store to another one (D406: Vercel Blob to R2, and back if the switch is
 * undone). A digest's file holds the full address of its audio, so a text file that names the old
 * store is rewritten to name the new one, and the manifest gets the hash of what was written.
 *
 * It can be stopped and run again: an object whose copy is newer than its source is left alone, so a
 * second pass just before the switch moves only what changed since the first.
 */

export interface StoreEnd {
  client: ConditionalBlobClient;
  /** The store's public address, no trailing slash. */
  base: string;
}

export interface CopyInput {
  from: StoreEnd;
  to: StoreEnd;
  /** False lists what a copy would do and writes nothing. */
  apply: boolean;
  fetch?: (url: string) => Promise<Response>;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface CopyResult {
  listed: number;
  bytes: number;
  /** Keys copied, or, without `apply`, the keys that would be. */
  copied: string[];
  /** How many of them named the old store and were rewritten. */
  rewritten: number;
  unchanged: number;
  /** Read, and found to be in the other store already: nothing was written. */
  already: number;
  /** Content files an earlier copy put there and the source no longer has: deleted. */
  removed: number;
}

/** Copies made only to be read once (the site's readThroughCopy), swept with nothing lost. */
const SKIPPED = "reads/";
/**
 * The CDN may serve an object's last version for up to a minute after a write, so a copy made this
 * soon after the source changed may hold the old bytes, and is made again.
 */
const SETTLED_MS = 120_000;
const AT_ONCE = 8;
const TRIES = 3;
const PAUSE_MS = 1_000;
const TEXT = /\.(?:json|md)$/;

export async function listStore(client: ConditionalBlobClient): Promise<BlobListItem[]> {
  const items: BlobListItem[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.list({ prefix: "", ...(cursor ? { cursor } : {}) });
    items.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor !== undefined);
  return items;
}

const maxAge = (header: string | null): number | null => {
  const seconds = /max-age=(\d+)/.exec(header ?? "")?.[1];
  return seconds === undefined ? null : Number(seconds);
};

const parseManifest = (text: string): ContentManifest => {
  const manifest = JSON.parse(text) as ContentManifest;
  if (typeof manifest.files !== "object" || manifest.files === null) {
    throw new Error("the store's manifest lists no files");
  }
  return manifest;
};

export async function copyStore(input: CopyInput): Promise<CopyResult> {
  const { from, to, apply } = input;
  const doFetch = input.fetch ?? ((url: string) => fetch(url, { cache: "no-store" }));
  const now = input.now ?? Date.now;
  const pause = input.pause ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = input.log ?? (() => {});

  const source = (await listStore(from.client)).filter(
    (item) => !item.pathname.startsWith(SKIPPED),
  );
  const held = new Map((await listStore(to.client)).map((item) => [item.pathname, item]));
  const manifestNow = await readCurrent(from.client, CONTENT_MANIFEST_KEY);
  if (manifestNow === null) throw new Error("the store to copy from has no content manifest");
  const manifest = parseManifest(manifestNow.text);
  // A save that stopped between a delete and its manifest: copied, the new store would name a file it
  // does not have, and every job that reads it would stop.
  const listed = new Set(source.map((item) => item.pathname));
  const lacking = Object.keys(manifest.files).filter((path) => !listed.has(CONTENT_PREFIX + path));
  if (lacking.length > 0) {
    throw new Error(`the manifest lists files the store lacks: ${lacking.slice(0, 5).join(", ")}`);
  }
  const heldManifest = held.get(CONTENT_MANIFEST_KEY);
  const earlier = heldManifest ? await readCurrent(to.client, CONTENT_MANIFEST_KEY) : null;
  const earlierFiles = earlier ? parseManifest(earlier.text).files : {};

  const pathOf = (key: string): string | null => {
    const path = key.startsWith(CONTENT_PREFIX) ? key.slice(CONTENT_PREFIX.length) : null;
    return path !== null && path in manifest.files ? path : null;
  };
  /**
   * Whether a pass that ended well made this copy: only such a pass writes the manifest, and last. A
   * pass that stopped may have copied a file as it was before a change, so what it left is read again.
   */
  const settled = (copy: BlobListItem): boolean =>
    heldManifest !== undefined && heldManifest.uploadedAt.getTime() > copy.uploadedAt.getTime();
  /** The hash the other store's manifest gives a copy, if that manifest speaks for it. */
  const recorded = (copy: BlobListItem, path: string | null): string | undefined =>
    path !== null && settled(copy) ? earlierFiles[path] : undefined;
  /** Already copied since it last changed, and, for a listed file, with its new hash on record. */
  const done = (item: BlobListItem): boolean => {
    const copy = held.get(item.pathname);
    // Audio is named by a hash of its bytes, so the same name and size is the same file. Going back
    // to Blob, this is what keeps the copy from spending a write on every recording Blob still has.
    // A listed file always answers to its hash instead.
    const path = pathOf(item.pathname);
    if (copy && path === null && !TEXT.test(item.pathname) && copy.size === item.size) return true;
    if (!copy || copy.uploadedAt.getTime() < item.uploadedAt.getTime() + SETTLED_MS) return false;
    return path === null ? settled(copy) : recorded(copy, path) !== undefined;
  };

  const objects = source.filter((item) => item.pathname !== CONTENT_MANIFEST_KEY);
  const todo = objects.filter((item) => !done(item));
  const bytes = todo.reduce((sum, item) => sum + item.size, 0);
  const result: CopyResult = {
    listed: source.length,
    bytes,
    copied: todo.map((item) => item.pathname),
    rewritten: 0,
    unchanged: objects.length - todo.length,
    already: 0,
    removed: 0,
  };
  if (!apply) return result;

  const files: Record<string, string> = {};
  for (const path of Object.keys(manifest.files)) {
    const hash = earlierFiles[path];
    if (hash !== undefined) files[path] = hash;
  }

  const read = async (item: BlobListItem): Promise<{ body: Uint8Array; headers: Headers }> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const response = await doFetch(item.url);
        const body = new Uint8Array(await response.arrayBuffer());
        if (response.ok) return { body, headers: response.headers };
        throw new Error(`${item.pathname}: the store answered ${response.status}`);
      } catch (error) {
        if (attempt >= TRIES) throw error;
        await pause(PAUSE_MS * attempt);
      }
    }
  };

  /** The object's bytes and how it is served. */
  const load = async (item: BlobListItem) => {
    const text = TEXT.test(item.pathname);
    // Written moments ago: the CDN may still answer with the version before, and nothing below
    // would notice. A count or a deleted episode's mark copied old is lost once the switch is made.
    if (text && now() - item.uploadedAt.getTime() < SETTLED_MS) {
      const current = await readCurrent(from.client, item.pathname);
      if (current !== null) {
        return {
          body: new TextEncoder().encode(current.text) as Uint8Array,
          type: contentType(item.pathname),
          seconds: CONTENT_CACHE_SECONDS,
        };
      }
    }
    const { body, headers } = await read(item);
    return {
      body,
      type: headers.get("content-type") ?? contentType(item.pathname),
      seconds:
        maxAge(headers.get("cache-control")) ??
        (text ? CONTENT_CACHE_SECONDS : DEFAULT_CACHE_MAX_AGE_SECONDS),
    };
  };

  /** Whether the other store already holds exactly these bytes: a read there is cheaper than a write. */
  const same = async (key: string, body: Uint8Array): Promise<boolean> => {
    const copy = held.get(key);
    if (!copy || copy.size !== body.byteLength) return false;
    const hash = recorded(copy, pathOf(key));
    if (hash !== undefined) return hash === sha256(body);
    const stored = await readCurrent(to.client, key);
    return stored !== null && stored.text === new TextDecoder().decode(body);
  };

  let finished = 0;
  await mapConcurrent(todo, AT_ONCE, async (item) => {
    const key = item.pathname;
    const loaded = await load(item);
    let body = loaded.body;
    const path = pathOf(key);
    if (path !== null && sha256(body) !== manifest.files[path]) {
      throw new Error(`${key} does not match the manifest: it is changing, run the copy again`);
    }
    if (path === null && !TEXT.test(key) && body.byteLength !== item.size) {
      throw new Error(`${key}: read ${body.byteLength} bytes of ${item.size}`);
    }
    if (TEXT.test(key)) {
      const text = new TextDecoder().decode(body);
      if (text.includes(from.base)) {
        body = new TextEncoder().encode(text.replaceAll(from.base, to.base));
        result.rewritten += 1;
      }
    }
    if (TEXT.test(key) && (await same(key, body))) result.already += 1;
    else {
      await to.client.put(key, body, {
        contentType: loaded.type,
        cacheControlMaxAge: loaded.seconds,
      });
    }
    if (path !== null) files[path] = sha256(body);
    finished += 1;
    if (finished % 100 === 0) log(`${finished} of ${todo.length} copied`);
  });

  const unhashed = Object.keys(manifest.files).filter((path) => !(path in files));
  if (unhashed.length > 0) {
    throw new Error(`no hash for ${unhashed.slice(0, 5).join(", ")}: run the copy again`);
  }
  const copied = new Set((await listStore(to.client)).map((item) => item.pathname));
  const missing = objects.filter((item) => !copied.has(item.pathname));
  if (missing.length > 0) {
    throw new Error(`${missing.length} objects did not arrive, first ${missing[0]?.pathname}`);
  }
  // Anything written or deleted since the first listing is in the copy as it was before.
  const stamp = (item: BlobListItem): string =>
    `${item.pathname}\t${item.uploadedAt.getTime()}\t${item.etag ?? ""}`;
  const after = (await listStore(from.client)).filter((item) => !item.pathname.startsWith(SKIPPED));
  const [first, last] = [source.map(stamp), after.map(stamp)];
  const [was, is] = [new Set(first), new Set(last)];
  const moved = last.find((entry) => !was.has(entry)) ?? first.find((entry) => !is.has(entry));
  if (moved) throw new Error(`${moved.split("\t")[0]} changed during the copy: run it again`);
  // Last, so a copy that stopped half way never reads as a whole store.
  await to.client.put(
    CONTENT_MANIFEST_KEY,
    new TextEncoder().encode(JSON.stringify({ ...manifest, files })),
    { contentType: "application/json", cacheControlMaxAge: CONTENT_CACHE_SECONDS },
  );

  // An episode deleted since the last copy would otherwise stay readable at its address.
  const gone = [...held.keys()].filter((key) => key.startsWith(CONTENT_PREFIX) && !listed.has(key));
  if (gone.length > 0) await to.client.del(gone);
  result.removed = gone.length;
  return result;
}
