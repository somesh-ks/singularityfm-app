import { createR2Client } from "@singularityfm/core/r2";
import { FAKE_R2, type FakeBucket, fakeBucket } from "@singularityfm/core/r2-test-server";
import { describe, expect, it, vi } from "vitest";
import site from "../../../../site.json" with { type: "json" };
import { makeStoreCopyCommand } from "../commands/storeCopy.js";
import type { CommandContext } from "../context.js";
import type { SqlClient } from "../store/configPaths.js";
import { contentStoreFrom, createR2BlobClient } from "./contentStore.js";
import { CONTENT_MANIFEST_KEY, sha256 } from "./contentSync.js";
import { copyStore } from "./storeCopy.js";

const OLD = "https://old.public.blob.vercel-storage.com";
const NEW = FAKE_R2.publicBase;
const HOUR = 3_600_000;

/** A store with one digest whose file names its audio by full address, as production's do. */
function store(base: string) {
  const bucket = fakeBucket();
  const settings = { ...FAKE_R2, publicBase: base };
  const client = createR2BlobClient(settings, createR2Client(settings, { fetch: bucket.fetch }));
  const read = (url: string) =>
    bucket.fetch(url.replace(base, FAKE_R2.publicBase), { method: "GET" });
  return { bucket, end: { client, base }, read };
}

const digest = (base: string) => `---\naudio:\n  url: ${base}/audio/2026-12-25.abc.mp3\n---\nText`;
const hash = (text: string | null) => sha256(new TextEncoder().encode(text ?? ""));

function fill(bucket: FakeBucket, base: string): void {
  const at = bucket.clock.now - HOUR;
  bucket.seed("content/Digests/2026-12-25.md", digest(base), at);
  bucket.seed("audio/2026-12-25.abc.mp3", new Uint8Array([1, 2, 255]), at);
  bucket.seed("audio/2026-12-25.json", JSON.stringify({ url: `${base}/audio/x.mp3` }), at);
  bucket.seed("reads/copy-1.json", "{}", at);
  const files = { "Digests/2026-12-25.md": hash(digest(base)) };
  bucket.seed(CONTENT_MANIFEST_KEY, JSON.stringify({ version: 1, updated_at: "x", files }), at);
}

describe("copyStore", () => {
  // The count is meant to be run first, on the live store, by someone still deciding.
  it("counts without writing until it is told to apply", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    const planned = await copyStore({ from: from.end, to: to.end, apply: false, fetch: from.read });
    expect(planned.copied).toHaveLength(3);
    expect(to.bucket.objects.size).toBe(0);
  });

  // A digest keeps its audio's full address: copied as it is, every old briefing would go on
  // playing from the store being left, and stop the day that store is blocked.
  it("points the files at the new address and gives the manifest their new hashes", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    const result = await copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    expect(result.rewritten).toBe(2);
    expect([...to.bucket.objects.keys()].some((key) => key.startsWith("reads/"))).toBe(false);
    const moved = to.bucket.text("content/Digests/2026-12-25.md");
    expect(moved).toBe(digest(NEW));
    const manifest = JSON.parse(to.bucket.text(CONTENT_MANIFEST_KEY) ?? "{}");
    expect(manifest.files["Digests/2026-12-25.md"]).toBe(hash(moved));
    expect(to.bucket.objects.get("audio/2026-12-25.abc.mp3")?.body).toEqual(
      new Uint8Array([1, 2, 255]),
    );
  });

  // The pass just before the switch must bring what changed since the first one, and keep the rest.
  it("copies only what changed when it runs again", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    await copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    from.bucket.clock.now += HOUR;
    to.bucket.clock.now += 2 * HOUR;
    const text = `${digest(OLD)} edited`;
    from.bucket.seed("content/Digests/2026-12-25.md", text);
    const files = { "Digests/2026-12-25.md": hash(text) };
    from.bucket.seed(CONTENT_MANIFEST_KEY, JSON.stringify({ version: 1, updated_at: "y", files }));
    const again = await copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    expect(again.copied).toEqual(["content/Digests/2026-12-25.md"]);
    const manifest = JSON.parse(to.bucket.text(CONTENT_MANIFEST_KEY) ?? "{}");
    expect(manifest.files["Digests/2026-12-25.md"]).toBe(hash(`${digest(NEW)} edited`));
  });

  // Going back to Blob, a write for each file it still has could pass its monthly limit and block it.
  it("writes nothing for files the other store already holds", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    await copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    from.bucket.calls.length = 0;
    const back = await copyStore({ from: to.end, to: from.end, apply: true, fetch: to.read });
    expect(from.bucket.calls.filter((call) => call.startsWith("PUT"))).toEqual([
      `PUT ${CONTENT_MANIFEST_KEY}`,
    ]);
    expect(back.already).toBe(back.copied.length);
    expect(from.bucket.text("content/Digests/2026-12-25.md")).toBe(digest(OLD));
  });

  // A copy stopped before its manifest leaves files that manifest does not describe. Trusted, the
  // next manifest names a hash the file does not have, and every job that reads the store stops.
  it("checks the file itself after a copy that stopped half way", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    const copy = () => copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    await copy();
    to.bucket.clock.now += HOUR;
    to.bucket.seed("content/Digests/2026-12-25.md", digest(NEW).replace("Text", "Tex2"));
    from.bucket.seed("content/Digests/2026-12-25.md", digest(OLD), to.bucket.clock.now);
    to.bucket.clock.now += HOUR;
    await copy();
    expect(to.bucket.text("content/Digests/2026-12-25.md")).toBe(digest(NEW));
  });

  // An episode deleted between the two copies would stay public at its address in the new store.
  it("deletes a content file the source no longer has, and leaves other files alone", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    to.bucket.seed("content/Podcasts/deleted.md", "gone");
    to.bucket.seed("audio/other.mp3", "kept");
    const result = await copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    expect(result.removed).toBe(1);
    expect(to.bucket.text("content/Podcasts/deleted.md")).toBeNull();
    expect(to.bucket.text("audio/other.mp3")).toBe("kept");
  });

  // Hundreds of recordings in one go: a single reset would send the owner back to the start.
  it("reads a file again when its connection drops half way", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    let drops = 1;
    const fetch = async (url: string) => {
      if (!url.endsWith(".mp3") || drops-- <= 0) return from.read(url);
      return new Response(new ReadableStream({ start: (body) => body.error(new Error("reset")) }));
    };
    const pause = async () => {};
    await copyStore({ from: from.end, to: to.end, apply: true, fetch, pause });
    expect(to.bucket.objects.get("audio/2026-12-25.abc.mp3")?.body).toHaveLength(3);
  });

  // Copied as it was before a charge, by a pass that then failed. Trusted for its later date, it
  // would give the new store too low a count, and the month could overspend.
  it("reads a file again when the pass that copied it did not finish", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    from.bucket.seed("state/usage.json", "[2]");
    to.bucket.clock.now += HOUR;
    to.bucket.seed("state/usage.json", "[1]");
    await copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    expect(to.bucket.text("state/usage.json")).toBe("[2]");
  });

  // A charge made seconds before the last copy, read through the CDN, would come over as it was.
  it("reads a file written moments ago from the store, not its public address", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    from.bucket.seed("state/usage.json", "[2]");
    const now = () => from.bucket.clock.now + 5_000;
    const stale = async (url: string) =>
      url.endsWith("usage.json") ? new Response("[1]") : from.read(url);
    await copyStore({ from: from.end, to: to.end, apply: true, fetch: stale, now });
    expect(to.bucket.text("state/usage.json")).toBe("[2]");
  });

  // Skipped by its size, a listed file that is no text gets no hash, and the new manifest drops it.
  it("lists a file that is not text after a copy that stopped before the manifest", async () => {
    const from = store(OLD);
    const to = store(NEW);
    from.bucket.seed("content/Pools/a.txt", "pool");
    to.bucket.seed("content/Pools/a.txt", "p00l");
    const manifest = { version: 1, updated_at: "x", files: { "Pools/a.txt": hash("pool") } };
    from.bucket.seed(CONTENT_MANIFEST_KEY, JSON.stringify(manifest));
    await copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    expect(to.bucket.text("content/Pools/a.txt")).toBe("pool");
    expect(JSON.parse(to.bucket.text(CONTENT_MANIFEST_KEY) ?? "{}").files).toEqual(manifest.files);
  });

  // A save cut short after its delete. Copied, both stores would name a file neither has, and every
  // job that reads the new one would stop.
  it("refuses a store whose manifest names a file it lacks, before it writes", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    const copy = () => copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read });
    await copy();
    from.bucket.objects.delete("content/Digests/2026-12-25.md");
    await expect(copy()).rejects.toThrow("the store lacks: Digests/2026-12-25.md");
    expect(to.bucket.text("content/Digests/2026-12-25.md")).toBe(digest(NEW));
  });

  // An episode deleted while the copy runs would come back with the switch.
  it("fails when a file is deleted from the source during the copy", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    const fetch = async (url: string) => {
      const response = await from.read(url);
      if (url.endsWith(".mp3")) from.bucket.objects.delete("audio/2026-12-25.abc.mp3");
      return response;
    };
    await expect(copyStore({ from: from.end, to: to.end, apply: true, fetch })).rejects.toThrow(
      "audio/2026-12-25.abc.mp3 changed during the copy",
    );
    // No manifest: the next pass must not trust what this one copied.
    expect(to.bucket.text(CONTENT_MANIFEST_KEY)).toBeNull();
  });

  it("stops on a file that does not match the manifest, before it writes a manifest", async () => {
    const from = store(OLD);
    const to = store(NEW);
    fill(from.bucket, OLD);
    from.bucket.seed("content/Digests/2026-12-25.md", "half written");
    await expect(
      copyStore({ from: from.end, to: to.end, apply: true, fetch: from.read }),
    ).rejects.toThrow("does not match the manifest");
    expect(to.bucket.text(CONTENT_MANIFEST_KEY)).toBeNull();
  });
});

describe("the store switch", () => {
  const context = (env: Record<string, string>) => {
    const errors: string[] = [];
    const log = { error: (line: string) => errors.push(line), info: () => {}, warn: () => {} };
    return { errors, ctx: { env, log, root: ".", json: false } as unknown as CommandContext };
  };

  // A scheduled job that began after the last copy would save into the store being left.
  it("gives a job no store while it is paused", () => {
    const env = { BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_x_y", SINGULARITY_STORE_PAUSED: "1" };
    expect(() => contentStoreFrom(env)).toThrow("paused for a move");
  });

  // Falling back to Blob would leave the site reading one store while the jobs write the other.
  it("throws rather than fall back to Blob when an R2 setting is missing", () => {
    const env = { SINGULARITY_BLOB_STORE: "r2", BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_x_y" };
    expect(() => contentStoreFrom(env)).toThrow("R2_ENDPOINT, R2_ACCESS_KEY_ID");
    expect(contentStoreFrom({ BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_x_y" })).not.toBeNull();
    expect(contentStoreFrom({})).toBeNull();
  });

  // Once R2 is live, a copy from Blob would put last month's files over today's.
  it("refuses to copy over the store in use", async () => {
    const to = store(site.files);
    const from = store(OLD);
    fill(from.bucket, OLD);
    const command = makeStoreCopyCommand({ r2: to.end.client, blob: from.end.client });
    const live = context({ SINGULARITY_BLOB_STORE: "r2" });
    expect(await command(["--to", "r2", "--apply"], live.ctx)).toBe(1);
    expect(live.errors[0]).toContain("is the store in use");
    expect(to.bucket.objects.size).toBe(0);
  });

  // The way back can be a new, empty Blob store: its address is only in its token.
  it("copies back into an empty Blob store", async () => {
    const r2 = store(site.files);
    const base = "https://abcdefgh.public.blob.vercel-storage.com";
    const blob = store(base);
    fill(r2.bucket, site.files);
    const live = context({
      SINGULARITY_BLOB_STORE: "r2",
      BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_AbCdEfGh_x",
    });
    const deps = { r2: r2.end.client, blob: blob.end.client, fetch: r2.read };
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    expect(await makeStoreCopyCommand(deps)(["--to", "blob", "--apply"], live.ctx)).toBe(0);
    expect(blob.bucket.text("content/Digests/2026-12-25.md")).toBe(digest(base));
  });

  // Vercel blocks the store when its month is used up, which is when the links most need to move.
  it("moves the share links without asking Vercel Blob", async () => {
    const from = store(OLD);
    from.end.client.list = async () => {
      throw new Error("blocked");
    };
    const asked: unknown[][] = [];
    const sql: SqlClient = {
      query: async (_text, values = []) => {
        asked.push(values);
        return [];
      },
    };
    const live = context({
      SINGULARITY_BLOB_STORE: "r2",
      BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_AbCdEfGh_x",
    });
    const command = makeStoreCopyCommand({ blob: from.end.client, sql });
    expect(await command(["--to", "r2", "--links"], live.ctx)).toBe(0);
    expect(asked).toContainEqual(["https://abcdefgh.public.blob.vercel-storage.com", site.files]);
  });
});
