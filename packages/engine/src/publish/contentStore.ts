import type { Env } from "@singularityfm/core";
import {
  createR2Client,
  missingR2Settings,
  type R2Client,
  type R2Settings,
  readR2Settings,
  storePaused,
  usesR2,
} from "@singularityfm/core/r2";
import site from "../../../../site.json" with { type: "json" };
import { type ConditionalBlobClient, createVercelBlobClient } from "./blob.js";

/** The content store's credentials, one place for every command (D406). */
export type StoreEnv = Partial<
  Pick<
    Env,
    | "BLOB_READ_WRITE_TOKEN"
    | "VERCEL_OIDC_TOKEN"
    | "BLOB_STORE_ID"
    | "SINGULARITY_BLOB_STORE"
    | "SINGULARITY_STORE_PAUSED"
    | "R2_ENDPOINT"
    | "R2_ACCESS_KEY_ID"
    | "R2_SECRET_ACCESS_KEY"
  >
>;

/** What a command prints when `contentStoreFrom` finds no store. */
export const NO_STORE =
  "BLOB_READ_WRITE_TOKEN is not set (nor VERCEL_OIDC_TOKEN with BLOB_STORE_ID), so there is no content store.";

/** R2 as the engine's store. Reads by URL go to the bucket itself, so none is ever an older copy. */
export function createR2BlobClient(
  settings: R2Settings,
  r2: R2Client = createR2Client(settings),
): ConditionalBlobClient {
  const keyOf = (url: string): string => {
    const { origin, pathname } = new URL(url);
    if (origin !== new URL(settings.publicBase).origin) {
      throw new Error("refusing to read a URL outside the R2 store with its credentials");
    }
    return decodeURIComponent(pathname.slice(1));
  };
  return {
    async put(pathname, body, options) {
      const stored = await r2.put(pathname, body, {
        contentType: options.contentType,
        cacheSeconds: options.cacheControlMaxAge,
        ...(options.ifMatch === undefined ? {} : { ifMatch: options.ifMatch }),
        ...(options.createOnly ? { createOnly: true } : {}),
      });
      return { url: stored.url, pathname, etag: stored.etag };
    },
    async fetchTagged(url) {
      const found = await r2.get(keyOf(url));
      return found === null ? null : { text: await found.response.text(), etag: found.etag };
    },
    async head(pathname) {
      const found = await r2.head(pathname);
      return found === null ? null : { url: found.url, etag: found.etag };
    },
    async del(pathnames) {
      for (const pathname of pathnames) await r2.del(pathname);
    },
    async list({ prefix, cursor }) {
      const page = await r2.list(prefix, cursor);
      return {
        blobs: page.objects.map(({ key, url, size, uploadedAt, etag }) => ({
          pathname: key,
          url,
          size,
          uploadedAt,
          etag,
        })),
        ...(page.cursor ? { cursor: page.cursor } : {}),
        hasMore: page.cursor !== undefined,
      };
    },
  };
}

/** The bucket's settings; throws, naming what is missing, when they do not reach it. */
function r2SettingsFrom(env: StoreEnv): R2Settings {
  const settings = readR2Settings(env, site.files);
  if (settings === null) {
    throw new Error(`the R2 store needs ${missingR2Settings(env).join(", ")}`);
  }
  return settings;
}

export const r2StoreFrom = (env: StoreEnv): ConditionalBlobClient =>
  createR2BlobClient(r2SettingsFrom(env));

/** Reads an R2 file by its public address, through the key: past the cache, and with the host down. */
export function r2Reader(env: StoreEnv): (url: string) => Promise<Response> {
  const r2 = createR2Client(r2SettingsFrom(env));
  return async (url) =>
    (await r2.get(decodeURIComponent(new URL(url).pathname.slice(1))))?.response ??
    new Response(null, { status: 404 });
}

/** Vercel Blob: the long-lived token, else the short-lived pair `vercel env pull` issues, else null. */
export function vercelStoreFrom(env: StoreEnv): ConditionalBlobClient | null {
  if (env.BLOB_READ_WRITE_TOKEN) return createVercelBlobClient(env.BLOB_READ_WRITE_TOKEN);
  const { VERCEL_OIDC_TOKEN: oidcToken, BLOB_STORE_ID: storeId } = env;
  return oidcToken && storeId ? createVercelBlobClient({ oidcToken, storeId }) : null;
}

/**
 * The content store this environment names, or null when it names none. With the switch on R2 and a
 * setting missing it throws: falling back to Blob would split the content between two stores. Paused
 * for a move it throws too, so a job that starts after the last copy stops before it spends anything.
 */
export function contentStoreFrom(env: StoreEnv): ConditionalBlobClient | null {
  if (storePaused(env)) {
    throw new Error(
      "the content store is paused for a move (SINGULARITY_STORE_PAUSED): docs/runbook.md section 17",
    );
  }
  return usesR2(env) ? r2StoreFrom(env) : vercelStoreFrom(env);
}
