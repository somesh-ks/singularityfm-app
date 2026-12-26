import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.restoreAllMocks());

import {
  createR2Client,
  missingR2Settings,
  R2ConditionError,
  readR2Settings,
  signS3,
} from "./r2.js";
import { FAKE_R2, fakeBucket } from "./r2TestServer.js";

const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("signS3", () => {
  // A wrong signature is refused by the bucket with a 403 and nothing else to go on. These are the
  // worked examples of Amazon's own documentation for Signature Version 4.
  const sign = (url: string, headers: Record<string, string>, method = "GET", bodyHash = EMPTY) =>
    signS3({
      method,
      url: new URL(url),
      headers,
      bodyHash,
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      now: new Date("2013-05-24T00:00:00Z"),
      region: "us-east-1",
    });
  const signature = (headers: Record<string, string>) => headers.authorization?.split("=").at(-1);

  it("matches the published signatures for a read, a write and a listing", async () => {
    expect(
      signature(
        await sign("https://examplebucket.s3.amazonaws.com/test.txt", { Range: "bytes=0-9" }),
      ),
    ).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
    expect(
      signature(
        await sign(
          "https://examplebucket.s3.amazonaws.com/test%24file.text",
          {
            Date: "Fri, 24 May 2013 00:00:00 GMT",
            "x-amz-storage-class": "REDUCED_REDUNDANCY",
          },
          "PUT",
          "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
        ),
      ),
    ).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
    expect(
      signature(await sign("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J", {})),
    ).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });
});

describe("the R2 client", () => {
  const client = (bucket = fakeBucket()) => ({
    bucket,
    r2: createR2Client(FAKE_R2, { fetch: bucket.fetch, pause: async () => {} }),
  });
  const bytes = (text: string) => new TextEncoder().encode(text);
  const options = { contentType: "application/json", cacheSeconds: 60 };

  // Two jobs that write the manifest at once: the second must be told, or an episode is lost.
  it("lets one of two writers through and tells the other", async () => {
    const { r2 } = client();
    const first = await r2.put("m.json", bytes("1"), { ...options, createOnly: true });
    await expect(
      r2.put("m.json", bytes("2"), { ...options, createOnly: true }),
    ).rejects.toMatchObject({ condition: "absent" });
    await r2.put("m.json", bytes("3"), { ...options, ifMatch: first.etag });
    await expect(
      r2.put("m.json", bytes("4"), { ...options, ifMatch: first.etag }),
    ).rejects.toBeInstanceOf(R2ConditionError);
    expect(await (await r2.get("m.json"))?.response.text()).toBe("3");
  });

  // A prune or a copy that read one page as the whole store would leave files behind.
  it("lists past the first page and reads keys with special characters back", async () => {
    const { bucket, r2 } = client(fakeBucket(2));
    for (const key of ["a/1.json", "a/2 & 3.json", "a/4(5)'.json", "b/6.json"])
      bucket.seed(key, key);
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await r2.list("a/", cursor);
      keys.push(...page.objects.map((object) => object.key));
      cursor = page.cursor;
    } while (cursor);
    expect(keys).toEqual(["a/1.json", "a/2 & 3.json", "a/4(5)'.json"]);
    expect(await r2.head("a/4(5)'.json")).toMatchObject({ size: 12 });
    expect(await r2.head("a/none.json")).toBeNull();
  });

  it("tries a passing fault again and names a lasting one without the store's own words", async () => {
    const bucket = fakeBucket();
    bucket.seed("a.json", "x");
    let faults = 2;
    const flaky = createR2Client(FAKE_R2, {
      pause: async () => {},
      fetch: async (url, init) => {
        faults -= 1;
        return faults >= 0 ? new Response("busy", { status: 503 }) : bucket.fetch(url, init);
      },
    });
    expect(await flaky.head("a.json")).not.toBeNull();
    const refused = createR2Client(FAKE_R2, {
      fetch: async () =>
        new Response("<Error><Code>AccessDenied</Code><Message>test-secret</Message></Error>", {
          status: 403,
        }),
    });
    await expect(refused.get("a.json")).rejects.toThrow("R2 answered 403 AccessDenied to a get");
  });
});

describe("a dropped connection", () => {
  const options = { contentType: "text/plain", cacheSeconds: 60, createOnly: true };
  const body = new TextEncoder().encode("same");

  /** The first request's answer is lost; `landed` says whether the request itself arrived. */
  const dropping = (bucket: ReturnType<typeof fakeBucket>, landed: boolean) => {
    vi.spyOn(crypto, "randomUUID")
      .mockReturnValueOnce("0-0-0-0-1")
      .mockReturnValueOnce("0-0-0-0-2");
    let dropped = false;
    return createR2Client(FAKE_R2, {
      pause: async () => {},
      fetch: async (url, init) => {
        if (dropped) return bucket.fetch(url, init);
        dropped = true;
        if (landed) await bucket.fetch(url, init);
        else await createR2Client(FAKE_R2, { fetch: bucket.fetch }).put("a.txt", body, options);
        throw new TypeError("fetch failed");
      },
    });
  };

  // The write landed and only its answer was lost. Called a conflict, a paid narration is thrown away.
  it("knows its own write when the second try meets it", async () => {
    const bucket = fakeBucket();
    const r2 = dropping(bucket, true);
    expect((await r2.put("a.txt", body, options)).etag).toBe((await r2.head("a.txt"))?.etag);
  });

  // Two requests can write one marker in the same millisecond. Judged by its bytes, both would own
  // it, and both would narrate and pay.
  it("does not take another writer's identical object for its own", async () => {
    await expect(dropping(fakeBucket(), false).put("a.txt", body, options)).rejects.toMatchObject({
      condition: "absent",
    });
  });
});

describe("a delete with no clear answer", () => {
  // Made again, it could remove the marker another request has put there since, and both would pay.
  it("is not made twice", async () => {
    const bucket = fakeBucket();
    bucket.seed("marker", "mine");
    const r2 = createR2Client(FAKE_R2, {
      pause: async () => {},
      fetch: async (url, init) => {
        await bucket.fetch(url, init);
        bucket.seed("marker", "theirs");
        throw new TypeError("fetch failed");
      },
    });
    await expect(r2.del("marker")).rejects.toThrow("fetch failed");
    expect(bucket.text("marker")).toBe("theirs");
  });
});

describe("the R2 settings", () => {
  it("names what is missing or malformed, never a value", () => {
    const env = {
      R2_ENDPOINT: "https://abc123.r2.cloudflarestorage.com/podcast/",
      R2_ACCESS_KEY_ID: "id",
      R2_SECRET_ACCESS_KEY: "secret",
    };
    expect(readR2Settings(env, "https://files.example/")).toEqual({
      endpoint: "https://abc123.r2.cloudflarestorage.com/podcast",
      accessKeyId: "id",
      secretAccessKey: "secret",
      publicBase: "https://files.example",
    });
    // Without the bucket's name every key would be read as a bucket.
    expect(
      missingR2Settings({ ...env, R2_ENDPOINT: "https://abc123.r2.cloudflarestorage.com" }),
    ).toEqual(["R2_ENDPOINT"]);
    expect(missingR2Settings({ R2_SECRET_ACCESS_KEY: "[SENSITIVE]" })).toEqual([
      "R2_ENDPOINT",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
    ]);
  });
});
