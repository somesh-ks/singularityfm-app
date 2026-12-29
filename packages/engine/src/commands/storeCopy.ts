import { parseArgs } from "node:util";
import { usesR2 } from "@singularityfm/core/r2";
import { vercelBlobBase } from "@singularityfm/core/vercel-blob";
import site from "../../../../site.json" with { type: "json" };
import { type CommandContext, type CommandRun, redact, secretsFromEnv } from "../context.js";
import { emit } from "../curate/output.js";
import type { ConditionalBlobClient } from "../publish/blob.js";
import { r2Reader, r2StoreFrom, vercelStoreFrom } from "../publish/contentStore.js";
import { CONTENT_MANIFEST_KEY } from "../publish/contentSync.js";
import { type CopyResult, copyStore, type StoreEnd } from "../publish/storeCopy.js";
import { connectConfigStore, databaseSecrets, type SqlClient } from "../store/configPaths.js";
import { moveShareLinks } from "../store/shareStore.js";

export const STORE_COPY_USAGE = "Usage: singularity store-copy --to <r2|blob> [--apply | --links]";

export interface StoreCopyDeps {
  r2?: ConditionalBlobClient;
  blob?: ConditionalBlobClient;
  sql?: SqlClient;
  fetch?: (url: string) => Promise<Response>;
}

/** The address as the store itself gives it: the copy rewrites files by it, so it is not worked out. */
async function blobEnd(client: ConditionalBlobClient, named: string | null): Promise<StoreEnd> {
  const any =
    (await client.list({ prefix: CONTENT_MANIFEST_KEY })).blobs[0] ??
    (await client.list({ prefix: "" })).blobs[0];
  // An empty store, a new one to go back to, can only be known by its token.
  const base = any ? new URL(any.url).origin : named;
  if (base === null) throw new Error("the Vercel Blob store is empty, so its address is unknown");
  return { client, base };
}

/** Objects in one page of a listing. */
const LIST_PAGE = 1_000;

const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

function describe(result: CopyResult, to: string, apply: boolean): string[] {
  const { copied, bytes, rewritten, unchanged, already, removed, listed } = result;
  if (apply) {
    return [
      `Copied ${copied.length - already} of ${listed} objects to ${to}; ${unchanged + already} were there already.`,
      `${rewritten} files named the old address and name the new one in the copy; ${removed} deleted since the last copy were deleted there too.`,
      "Share links are not moved yet: run it with --links once the site uses the new store.",
    ];
  }
  // Vercel counts a listing as a write: one to find the address, then the store before and after.
  const lists = 1 + 2 * Math.ceil(listed / LIST_PAGE);
  return [
    `Would copy ${copied.length} of ${listed} objects (${megabytes(bytes)}) to ${to}; ${unchanged} are there already. Nothing was written.`,
    to === "r2"
      ? `On Vercel's free plan this can use up to ${copied.length} of the month's 10,000 simple operations. Add --apply to copy.`
      : `On Vercel's free plan each copy can use about ${copied.length + 1 + lists} of the month's 2,000 writes (the manifest and ${lists} listings count too), less one for each file Blob still holds unchanged. Past that Vercel blocks the store. Add --apply to copy.`,
  ];
}

export function makeStoreCopyCommand(deps: StoreCopyDeps = {}): CommandRun {
  return async (args: string[], ctx: CommandContext) => {
    let to: string | undefined;
    let apply = false;
    let links = false;
    try {
      const { values } = parseArgs({
        args,
        options: {
          to: { type: "string" },
          apply: { type: "boolean" },
          links: { type: "boolean" },
        },
      });
      to = values.to;
      apply = values.apply === true;
      links = values.links === true;
    } catch (error) {
      ctx.log.error(`${error instanceof Error ? error.message : "invalid"}. ${STORE_COPY_USAGE}`);
      return 2;
    }
    if ((to !== "r2" && to !== "blob") || (apply && links)) {
      ctx.log.error(STORE_COPY_USAGE);
      return 2;
    }
    // Only ever from the store in use: the other way round, old files would replace new ones. The
    // links may go either way at any time, so a move given up half way can put them back.
    if (!links && usesR2(ctx.env) === (to === "r2")) {
      ctx.log.error(
        `${to === "r2" ? "R2" : "Vercel Blob"} is the store in use (SINGULARITY_BLOB_STORE); a copy goes from it, never over it.`,
      );
      return 1;
    }
    const databaseUrl = ctx.env.DATABASE_URL;
    const secrets = [
      ...secretsFromEnv(ctx.env),
      ...(databaseUrl ? databaseSecrets(databaseUrl) : []),
    ];
    // Vercel Blob's address, worked out from the token alone.
    const named = vercelBlobBase(ctx.env.BLOB_READ_WRITE_TOKEN, ctx.env.BLOB_STORE_ID);
    try {
      if (links) {
        // Never asked for: this must still run on the day Vercel has blocked the store.
        if (named === null) throw new Error("BLOB_READ_WRITE_TOKEN is not set or malformed");
        const sql = deps.sql ?? (databaseUrl ? await connectConfigStore(databaseUrl) : null);
        if (!sql) throw new Error("DATABASE_URL is not set, so there are no share links to move");
        const [from, next] = to === "r2" ? [named, site.files] : [site.files, named];
        const moved = await moveShareLinks(sql, from, next);
        emit(ctx, [`${moved} share links now name ${next}.`], { to, links: moved });
        return 0;
      }
      const vercel = deps.blob ?? vercelStoreFrom(ctx.env);
      if (vercel === null) throw new Error("BLOB_READ_WRITE_TOKEN is not set");
      const blob = await blobEnd(vercel, named);
      const r2: StoreEnd = { client: deps.r2 ?? r2StoreFrom(ctx.env), base: site.files };
      const [source, target] = to === "r2" ? [blob, r2] : [r2, blob];
      const read = deps.fetch ?? (to === "blob" && !deps.r2 ? r2Reader(ctx.env) : undefined);
      const result = await copyStore({
        from: source,
        to: target,
        apply,
        ...(read ? { fetch: read } : {}),
        log: (line) => ctx.log.info(line),
      });
      emit(ctx, describe(result, to, apply), {
        to,
        apply,
        listed: result.listed,
        copied: result.copied.length,
        rewritten: result.rewritten,
        unchanged: result.unchanged + result.already,
        removed: result.removed,
        bytes: result.bytes,
      });
      return 0;
    } catch (error) {
      ctx.log.error(redact(error instanceof Error ? error.message : String(error), secrets));
      return 1;
    }
  };
}

export const run: CommandRun = makeStoreCopyCommand();
