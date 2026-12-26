import { createR2Client } from "@singularityfm/core/r2";
import { FAKE_R2, fakeBucket } from "@singularityfm/core/r2-test-server";
import { describe, expect, it } from "vitest";
import site from "../../../../site.json" with { type: "json" };
import { updateCurrent } from "./blobStore";
import {
  blobSecretsOf,
  readBlobCredentials,
  readNarrateConfig,
  readPublicBlobBase,
} from "./config";
import { createR2BlobStore } from "./r2BlobStore";

const JSON_FILE = { contentType: "application/json", cacheSeconds: 60 };

function open() {
  const bucket = fakeBucket();
  const store = createR2BlobStore(
    FAKE_R2,
    (url, init) => bucket.fetch(url, init),
    createR2Client(FAKE_R2, { fetch: bucket.fetch }),
  );
  return { bucket, store };
}

describe("the R2 narrate store", () => {
  // The narration marker: two requests find the same abandoned marker. If both could clear it, both
  // would narrate the briefing and pay for it twice.
  it("lets only one of two requests clear an abandoned marker", async () => {
    const { store } = open();
    await store.create("audio/x.lock", "old", JSON_FILE);
    const seen = await store.head("audio/x.lock");
    if (!seen) throw new Error("the marker was not stored");
    expect(await Promise.all([store.delIfUnchanged(seen), store.delIfUnchanged(seen)])).toEqual(
      expect.arrayContaining([true, false]),
    );
    expect(await store.create("audio/x.lock", "new", JSON_FILE)).toBe(true);
    expect(await store.delIfUnchanged(seen)).toBe(false);
    expect(await store.head("audio/x.lock")).not.toBeNull();
  });

  // The month's character count: a write on a stale read erases a charge (2026-11-04).
  it("keeps both changes when two writers update one document at once", async () => {
    const bucket = fakeBucket();
    // The public address may answer from a cache, so a read through it fails here.
    const cached = async () => {
      throw new Error("read through the public address");
    };
    const store = createR2BlobStore(
      FAKE_R2,
      cached,
      createR2Client(FAKE_R2, { fetch: bucket.fetch }),
    );
    bucket.seed("state/usage.json", "[]");
    const add = (name: string) =>
      updateCurrent(store, "state/usage.json", JSON_FILE, (text) =>
        JSON.stringify([...JSON.parse(text ?? "[]"), name]),
      );
    await Promise.all([add("a"), add("b")]);
    expect(JSON.parse(bucket.text("state/usage.json") ?? "[]").sort()).toEqual(["a", "b"]);
  });
});

describe("taking over a narration left unfinished", () => {
  // Two takers would each pay to narrate the same briefing.
  it("lets one contender through again after a delete that failed", async () => {
    const bucket = fakeBucket();
    let deletes = 0;
    const client = createR2Client(FAKE_R2, {
      fetch: async (url, init) =>
        init.method === "DELETE" && deletes++ === 0
          ? new Response("", { status: 403 })
          : bucket.fetch(url, init),
    });
    const store = createR2BlobStore(FAKE_R2, bucket.fetch, client);
    bucket.seed("marker.json", "{}");
    const first = await store.head("marker.json");
    if (!first) throw new Error("no marker");
    await expect(store.delIfUnchanged(first)).rejects.toThrow();
    const left = await store.head("marker.json");
    if (!left) throw new Error("no marker");
    // Both read the same leftover before either claims it, and the first claim's delete fails too.
    deletes = 0;
    await expect(store.delIfUnchanged(left)).rejects.toThrow();
    expect(await store.delIfUnchanged(left)).toBe(false);
  });
});

describe("the site's store settings", () => {
  const blob = { BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_abcdefgh_secret" };
  const r2 = {
    R2_ENDPOINT: "https://abc123.r2.cloudflarestorage.com/podcast",
    R2_ACCESS_KEY_ID: "id-value",
    R2_SECRET_ACCESS_KEY: "secret-value",
  };

  // The keys are saved days before the move: read early, the site would open an empty bucket.
  it("stays on Vercel Blob until the switch says r2, whatever keys are set", () => {
    expect(readBlobCredentials({ ...blob, ...r2 })).toEqual({ token: blob.BLOB_READ_WRITE_TOKEN });
    expect(readPublicBlobBase({ ...blob, ...r2 })).toContain("vercel-storage.com");
  });

  // Half on Blob, a listener's episode would be saved where the jobs no longer look.
  it("uses R2 alone once switched, and is unavailable rather than half on Blob", () => {
    const on = { SINGULARITY_BLOB_STORE: "r2" };
    const credentials = readBlobCredentials({ ...blob, ...r2, ...on });
    expect(credentials).toMatchObject({ r2: { publicBase: site.files } });
    expect(blobSecretsOf(credentials)).toEqual(["id-value", "secret-value"]);
    expect(readPublicBlobBase({ ...blob, ...on })).toBe(site.files);
    expect(readBlobCredentials({ ...blob, ...on })).toBeNull();
  });

  // A charge recorded between the last copy and the switch stays in the store being left.
  it("cannot narrate while the move has it paused, and still reads", () => {
    const keys = { ...blob, SPEECHIFY_API_KEY: "test-key" };
    expect(readNarrateConfig({ ...keys, SINGULARITY_STORE_PAUSED: "0" })).not.toBeNull();
    const paused = { ...keys, SINGULARITY_STORE_PAUSED: "1" };
    expect(readNarrateConfig(paused)).toBeNull();
    expect(readBlobCredentials(paused)).not.toBeNull();
  });
});
