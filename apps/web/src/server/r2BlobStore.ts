import {
  createR2Client,
  type R2Client,
  R2ConditionError,
  type R2Settings,
} from "@singularityfm/core/r2";
import {
  type BlobEntry,
  type BlobFetch,
  type BlobWriteOptions,
  MAX_TEXT_BYTES,
  type NarrateBlobStore,
  readPublicText,
  readText,
  withLimit,
} from "./blobStore";
import { BLOB_CALL_TIMEOUT_MS } from "./functionLimits.mjs";

const bytesOf = (body: Uint8Array | string): Uint8Array =>
  typeof body === "string" ? new TextEncoder().encode(body) : body;

/**
 * The R2 bucket as /api/narrate's store (D406). The CDN work Vercel Blob needs is gone: `textOf`
 * reads the bucket itself, which always answers with the last write.
 */
export function createR2BlobStore(
  settings: R2Settings,
  doFetch: BlobFetch,
  r2: R2Client = createR2Client(settings),
): NarrateBlobStore {
  const write = async (
    pathname: string,
    body: Uint8Array | string,
    options: BlobWriteOptions,
    condition: { ifMatch?: string; createOnly?: boolean } = {},
  ): Promise<{ url: string }> =>
    withLimit(options.timeoutMs ?? BLOB_CALL_TIMEOUT_MS, (signal) =>
      r2.put(
        pathname,
        bytesOf(body),
        { contentType: options.contentType, cacheSeconds: options.cacheSeconds, ...condition },
        signal,
      ),
    );

  /** Whether a conditional write landed. */
  const landed = async (writing: Promise<unknown>): Promise<boolean> => {
    try {
      await writing;
      return true;
    } catch (error) {
      if (error instanceof R2ConditionError) return false;
      throw error;
    }
  };

  const del = (pathname: string): Promise<void> =>
    withLimit(BLOB_CALL_TIMEOUT_MS, (signal) => r2.del(pathname, signal));

  return {
    async head(pathname): Promise<BlobEntry | null> {
      const found = await withLimit(BLOB_CALL_TIMEOUT_MS, (signal) => r2.head(pathname, signal));
      if (found === null) return null;
      return {
        pathname,
        url: found.url,
        uploadedAt: found.uploadedAt.getTime(),
        size: found.size,
        version: found.etag.replace(/[^A-Za-z0-9]/g, ""),
        etag: found.etag,
      };
    },

    fetchText: (url) => readPublicText(url, doFetch),

    textOf: (entry) =>
      withLimit(BLOB_CALL_TIMEOUT_MS, async (signal) => {
        const found = await r2.get(entry.pathname, signal);
        if (found === null) throw new Error(`${entry.pathname} was deleted while it was read`);
        return readText(found.response, MAX_TEXT_BYTES);
      }),

    put: async (pathname, body, options) => ({
      url: (await write(pathname, body, options)).url,
    }),

    create: (pathname, body, options) =>
      landed(write(pathname, body, options, { createOnly: true })),

    replace: (pathname, body, options, etag) =>
      landed(write(pathname, body, options, { ifMatch: etag })),

    del,

    /**
     * R2 has no conditional delete, so the object is first overwritten on the condition that it is
     * still the one read, which only one contender can do, and then deleted. The new body is unlike
     * any other, because R2 makes the ETag from the bytes: with a fixed one, a marker left by a
     * delete that failed would match every contender. What stands between the two is a
     * fresh object: `create` still refuses, as it would for a live marker.
     */
    async delIfUnchanged(entry) {
      if (entry.etag === null) throw new Error(`${entry.pathname} has no ETag to match`);
      const mine = await landed(
        write(
          entry.pathname,
          crypto.randomUUID(),
          { contentType: "text/plain", cacheSeconds: 0 },
          { ifMatch: entry.etag },
        ),
      );
      if (mine) await del(entry.pathname);
      return mine;
    },
  };
}
