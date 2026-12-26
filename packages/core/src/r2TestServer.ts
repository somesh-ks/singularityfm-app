import { createHash } from "node:crypto";
import type { R2Fetch, R2Settings } from "./r2.js";

/** Test helper: an in-memory bucket that answers S3 requests the way R2 documents it does. */

export const FAKE_R2: R2Settings = {
  endpoint: "https://account.r2.cloudflarestorage.com/podcast",
  accessKeyId: "test-key-id",
  secretAccessKey: "test-secret",
  publicBase: "https://files.example",
};

interface Stored {
  body: Uint8Array;
  etag: string;
  at: number;
  headers: Record<string, string>;
}

export interface FakeBucket {
  /** Answers the S3 endpoint and, for a GET with no signature, the public address. */
  fetch: R2Fetch;
  objects: Map<string, Stored>;
  /** "PUT audio/x.mp3", in order. */
  calls: string[];
  text(key: string): string | null;
  seed(key: string, body: string | Uint8Array, at?: number): void;
  clock: { now: number };
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function fakeBucket(pageSize = 1000): FakeBucket {
  const objects = new Map<string, Stored>();
  const calls: string[] = [];
  const clock = { now: Date.UTC(2026, 11, 26, 7) };
  const store = (key: string, body: Uint8Array, headers: Record<string, string>, at: number) => {
    const etag = `"${createHash("md5").update(body).digest("hex")}"`;
    objects.set(key, { body, etag, at, headers });
    return etag;
  };
  const error = (status: number, code: string) =>
    new Response(`<?xml version="1.0"?><Error><Code>${code}</Code></Error>`, { status });

  const list = (url: URL): Response => {
    const prefix = url.searchParams.get("prefix") ?? "";
    const from = Number(url.searchParams.get("continuation-token") ?? 0);
    const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
    const page = keys.slice(from, from + pageSize);
    const more = from + pageSize < keys.length;
    const contents = page.map((key) => {
      const found = objects.get(key) as Stored;
      return `<Contents><Key>${escapeXml(key)}</Key><LastModified>${new Date(found.at).toISOString()}</LastModified><ETag>${escapeXml(found.etag)}</ETag><Size>${found.body.byteLength}</Size></Contents>`;
    });
    return new Response(
      `<ListBucketResult><IsTruncated>${more}</IsTruncated>${contents.join("")}${more ? `<NextContinuationToken>${from + pageSize}</NextContinuationToken>` : ""}</ListBucketResult>`,
    );
  };

  const fetch: R2Fetch = async (target, init) => {
    const url = new URL(target);
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    const isPublic = url.origin === FAKE_R2.publicBase;
    const root = isPublic ? "/" : `${new URL(FAKE_R2.endpoint).pathname}/`;
    if (!isPublic && !headers.get("authorization")) return error(403, "AccessDenied");
    const key = decodeURIComponent(url.pathname.slice(root.length));
    calls.push(`${method} ${key || `?${url.searchParams.get("prefix") ?? ""}`}`);
    if (key === "") return list(url);
    const found = objects.get(key);
    if (method === "PUT") {
      const match = headers.get("if-match");
      if (match !== null && match !== found?.etag) return error(412, "PreconditionFailed");
      if (headers.get("if-none-match") === "*" && found) return error(412, "PreconditionFailed");
      const etag = store(
        key,
        new Uint8Array(await new Response(init.body).arrayBuffer()),
        {
          "content-type": headers.get("content-type") ?? "",
          "cache-control": headers.get("cache-control") ?? "",
          "x-amz-meta-write": headers.get("x-amz-meta-write") ?? "",
        },
        ++clock.now,
      );
      return new Response(null, { status: 200, headers: { etag } });
    }
    if (method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    if (!found)
      return method === "HEAD" ? new Response(null, { status: 404 }) : error(404, "NoSuchKey");
    return new Response(method === "HEAD" ? null : (found.body as Uint8Array<ArrayBuffer>), {
      headers: {
        ...found.headers,
        etag: found.etag,
        "last-modified": new Date(found.at).toUTCString(),
        "content-length": String(found.body.byteLength),
      },
    });
  };

  return {
    fetch,
    objects,
    calls,
    clock,
    text: (key) => {
      const found = objects.get(key);
      return found ? new TextDecoder().decode(found.body) : null;
    },
    seed: (key, body, at = clock.now) => {
      store(
        key,
        typeof body === "string" ? new TextEncoder().encode(body) : body,
        { "content-type": "application/octet-stream", "cache-control": "public, max-age=60" },
        at,
      );
    },
  };
}
