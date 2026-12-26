/**
 * Cloudflare R2 over its S3 API, for the engine's jobs and the site's functions (D406). Requests are
 * signed here with Web Crypto (AWS Signature Version 4), so no SDK is loaded: the five calls below
 * are all the content store needs. Unlike a read by public URL, every call here goes to the bucket
 * itself, past the CDN, and R2 is strongly consistent: a read sees the last write.
 */

/** What reaches the bucket. The values are credentials: never log them. */
export interface R2Settings {
  /** "https://<account>.r2.cloudflarestorage.com/<bucket>", as the bucket's page shows it. */
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** The bucket's public address, no trailing slash: `files` in site.json. */
  publicBase: string;
}

/** The variables that switch the content store to R2 and reach it. */
export interface R2Env {
  /** "r2" keeps the content store in R2. Anything else leaves it in Vercel Blob. */
  SINGULARITY_BLOB_STORE?: string | undefined;
  /** "1" keeps the site and the jobs from writing to the store, for the last copy of a move. */
  SINGULARITY_STORE_PAUSED?: string | undefined;
  R2_ENDPOINT?: string | undefined;
  R2_ACCESS_KEY_ID?: string | undefined;
  R2_SECRET_ACCESS_KEY?: string | undefined;
}

export const usesR2 = (env: R2Env): boolean => env.SINGULARITY_BLOB_STORE?.trim() === "r2";

export const storePaused = (env: R2Env): boolean => env.SINGULARITY_STORE_PAUSED?.trim() === "1";

const ENDPOINT =
  /^https:\/\/[a-z0-9]+(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
/** What `vercel env pull` writes in place of a hidden value. */
const PLACEHOLDER = "[SENSITIVE]";

/** The names of the R2 settings that are missing or unusable, never their values. */
export function missingR2Settings(env: R2Env): string[] {
  const usable = (value: string | undefined): boolean =>
    Boolean(value?.trim()) && value?.trim() !== PLACEHOLDER;
  return [
    ...(ENDPOINT.test(env.R2_ENDPOINT?.trim().replace(/\/$/, "") ?? "") ? [] : ["R2_ENDPOINT"]),
    ...(usable(env.R2_ACCESS_KEY_ID) ? [] : ["R2_ACCESS_KEY_ID"]),
    ...(usable(env.R2_SECRET_ACCESS_KEY) ? [] : ["R2_SECRET_ACCESS_KEY"]),
  ];
}

/** The settings, or null when one is missing. Says nothing about the switch: ask `usesR2` first. */
export function readR2Settings(env: R2Env, publicBase: string): R2Settings | null {
  if (missingR2Settings(env).length > 0) return null;
  return {
    endpoint: (env.R2_ENDPOINT ?? "").trim().replace(/\/$/, ""),
    accessKeyId: (env.R2_ACCESS_KEY_ID ?? "").trim(),
    secretAccessKey: (env.R2_SECRET_ACCESS_KEY ?? "").trim(),
    publicBase: publicBase.replace(/\/$/, ""),
  };
}

/** A conditional write the bucket refused: the object changed ("match") or was there ("absent"). */
export class R2ConditionError extends Error {
  override name = "R2ConditionError";
  constructor(readonly condition: "match" | "absent") {
    super(
      condition === "absent" ? "R2: the object already exists" : "R2: the object has changed since",
    );
  }
}

/** Any other refusal. The status and the store's error code only: a body can echo the request. */
export class R2Error extends Error {
  override name = "R2Error";
  constructor(
    readonly status: number,
    call: string,
    code: string | null,
  ) {
    super(`R2 answered ${status}${code ? ` ${code}` : ""} to a ${call}`);
  }
}

export interface R2Object {
  key: string;
  url: string;
  /** Quoted, as the store sends it. */
  etag: string;
  size: number;
  uploadedAt: Date;
}

export interface R2PutOptions {
  contentType: string;
  cacheSeconds: number;
  /** Write only if the object still carries this ETag. */
  ifMatch?: string;
  /** Write only if nothing is stored at the key. */
  createOnly?: boolean;
}

export type R2Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface R2Client {
  head(key: string, signal?: AbortSignal): Promise<R2Object | null>;
  get(key: string, signal?: AbortSignal): Promise<{ response: Response; etag: string } | null>;
  put(
    key: string,
    body: Uint8Array,
    options: R2PutOptions,
    signal?: AbortSignal,
  ): Promise<{ url: string; etag: string }>;
  del(key: string, signal?: AbortSignal): Promise<void>;
  list(
    prefix: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<{ objects: R2Object[]; cursor?: string }>;
}

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (body: Uint8Array): Promise<string> =>
  hex(await crypto.subtle.digest("SHA-256", body as Uint8Array<ArrayBuffer>));

async function hmac(key: ArrayBuffer | Uint8Array, text: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey(
    "raw",
    key as ArrayBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", imported, encoder.encode(text));
}

/** RFC 3986: encodeURIComponent leaves five characters that a signature must have encoded. */
const encode = (text: string): string =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
const encodePath = (path: string): string => path.split("/").map(encode).join("/");

export interface SignInput {
  method: string;
  url: URL;
  headers: Record<string, string>;
  bodyHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  now: Date;
  /** "auto" for R2. */
  region?: string;
}

/** The headers of an S3 request signed with AWS Signature Version 4. `url` is already encoded. */
export async function signS3(input: SignInput): Promise<Record<string, string>> {
  const { url, now, region = "auto" } = input;
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(input.headers).map(([name, value]) => [name.toLowerCase(), value.trim()]),
    ),
    host: url.host,
    "x-amz-content-sha256": input.bodyHash,
    "x-amz-date": stamp,
  };
  const names = Object.keys(headers).sort();
  const signed = names.join(";");
  const query = [...url.searchParams]
    .map(([name, value]) => `${encode(name)}=${encode(value)}`)
    .sort()
    .join("&");
  const request = [
    input.method,
    url.pathname,
    query,
    ...names.map((name) => `${name}:${headers[name]}`),
    "",
    signed,
    input.bodyHash,
  ].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, await sha256(encoder.encode(request))].join(
    "\n",
  );
  let key: ArrayBuffer | Uint8Array = encoder.encode(`AWS4${input.secretAccessKey}`);
  for (const part of [day, region, "s3", "aws4_request"]) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));
  // `host` is signed but not returned: fetch sets it, and refuses to be given it.
  const { host: _host, ...sent } = headers;
  return {
    ...sent,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (text: string): string =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_all, hexCode, code, name) =>
    name
      ? (ENTITIES[String(name).toLowerCase()] ?? "")
      : String.fromCodePoint(hexCode ? Number.parseInt(hexCode, 16) : Number(code)),
  );
const tag = (xml: string, name: string): string | null => {
  const found = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
  return found === undefined ? null : unescapeXml(found);
};

/**
 * A call the store turned away for a moment, or whose connection dropped, is made again, this many
 * times in all. R2 takes about one write a second to one key and answers 429 past that, so the waits
 * double and are spread out: writers that met once must not meet again.
 */
const TRIES = 5;
const PAUSE_MS = 300;
/** Marks an object with the write that made it, the same on every try of that write. */
const WRITE_HEADER = "x-amz-meta-write";
const passing = (status: number): boolean => status === 429 || status >= 500;

export interface R2Deps {
  fetch?: R2Fetch;
  now?: () => Date;
  pause?: (ms: number) => Promise<void>;
}

export function createR2Client(settings: R2Settings, deps: R2Deps = {}): R2Client {
  const doFetch: R2Fetch = deps.fetch ?? ((url, init) => fetch(url, init));
  const now = deps.now ?? (() => new Date());
  const pause = deps.pause ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const urlOf = (key: string): string => `${settings.publicBase}/${encodePath(key)}`;

  /**
   * `unsure` when an earlier try got no clear answer, so it may have landed. A delete is then never
   * made again: it has no condition, and by the second try the key may hold someone else's object
   * (another request's narration marker, and both would narrate and pay).
   */
  const send = async (
    method: "GET" | "HEAD" | "PUT" | "DELETE",
    target: { key?: string; query?: Record<string, string> },
    options: { headers?: Record<string, string>; body?: Uint8Array; signal?: AbortSignal } = {},
  ): Promise<{ response: Response; unsure: boolean }> => {
    const url = new URL(
      `${settings.endpoint}${target.key === undefined ? "" : `/${encodePath(target.key)}`}`,
    );
    url.search = Object.entries(target.query ?? {})
      .map(([name, value]) => `${encode(name)}=${encode(value)}`)
      .join("&");
    const bodyHash = await sha256(options.body ?? new Uint8Array());
    let unsure = false;
    for (let attempt = 1; ; attempt += 1) {
      options.signal?.throwIfAborted();
      const headers = await signS3({
        method,
        url,
        headers: options.headers ?? {},
        bodyHash,
        accessKeyId: settings.accessKeyId,
        secretAccessKey: settings.secretAccessKey,
        now: now(),
      });
      try {
        const response = await doFetch(url.toString(), {
          method,
          headers,
          cache: "no-store",
          ...(options.body ? { body: options.body as Uint8Array<ArrayBuffer> } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        const again = method === "DELETE" ? response.status === 429 : passing(response.status);
        if (!again || attempt >= TRIES) return { response, unsure };
        unsure ||= response.status !== 429;
        await response.body?.cancel().catch(() => undefined);
      } catch (error) {
        if (method === "DELETE" || attempt >= TRIES || options.signal?.aborted) throw error;
        unsure = true;
      }
      await pause(PAUSE_MS * 2 ** (attempt - 1) * (0.5 + Math.random()));
    }
  };

  const refuse = async (response: Response, call: string): Promise<never> => {
    const text = await response.text().catch(() => "");
    throw new R2Error(
      response.status,
      call,
      /^[A-Za-z]+$/.exec(tag(text, "Code") ?? "")?.[0] ?? null,
    );
  };

  const etagOf = (response: Response, call: string): string => {
    // A weak mark (a compressed answer) is dropped: a conditional write needs the ETag as stored.
    const etag = response.headers.get("etag")?.replace(/^W\//, "");
    if (!etag) throw new Error(`R2 sent no ETag with a ${call}`);
    return etag;
  };

  return {
    async head(key, signal) {
      const { response } = await send("HEAD", { key }, { ...(signal ? { signal } : {}) });
      if (response.status === 404) return null;
      if (!response.ok) return refuse(response, "head");
      return {
        key,
        url: urlOf(key),
        etag: etagOf(response, "head"),
        size: Number(response.headers.get("content-length") ?? 0),
        uploadedAt: new Date(response.headers.get("last-modified") ?? 0),
      };
    },

    async get(key, signal) {
      const { response } = await send("GET", { key }, { ...(signal ? { signal } : {}) });
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return null;
      }
      if (!response.ok) return refuse(response, "get");
      return { response, etag: etagOf(response, "get") };
    },

    async put(key, body, options, signal) {
      const write = crypto.randomUUID();
      const { response, unsure } = await send(
        "PUT",
        { key },
        {
          headers: {
            "content-type": options.contentType,
            "cache-control": `public, max-age=${options.cacheSeconds}`,
            [WRITE_HEADER]: write,
            ...(options.ifMatch === undefined ? {} : { "if-match": options.ifMatch }),
            ...(options.createOnly ? { "if-none-match": "*" } : {}),
          },
          body,
          ...(signal ? { signal } : {}),
        },
      );
      // R2 documents 412. An S3 store may answer 404 when the object to match is gone.
      const gone = response.status === 404 && options.ifMatch !== undefined;
      if (response.status === 412 || gone) {
        await response.body?.cancel().catch(() => undefined);
        // An earlier try may have landed and be what this one ran into. Then this write is stored.
        // The mark says whose it is: two requests can write the same bytes, and only one owns them.
        const read = unsure
          ? (await send("HEAD", { key }, { ...(signal ? { signal } : {}) })).response
          : null;
        if (read?.ok && read.headers.get(WRITE_HEADER) === write) {
          return { url: urlOf(key), etag: etagOf(read, "head") };
        }
        throw new R2ConditionError(options.createOnly ? "absent" : "match");
      }
      if (!response.ok) return refuse(response, "put");
      return { url: urlOf(key), etag: etagOf(response, "put") };
    },

    async del(key, signal) {
      const { response } = await send("DELETE", { key }, { ...(signal ? { signal } : {}) });
      if (!response.ok && response.status !== 404) return refuse(response, "delete");
    },

    async list(prefix, cursor, signal) {
      const { response } = await send(
        "GET",
        {
          query: {
            "list-type": "2",
            prefix,
            ...(cursor ? { "continuation-token": cursor } : {}),
          },
        },
        { ...(signal ? { signal } : {}) },
      );
      if (!response.ok) return refuse(response, "list");
      const xml = await response.text();
      const objects = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((match) => {
        const entry = match[1] ?? "";
        const key = tag(entry, "Key");
        if (key === null) throw new Error("R2 listed an object with no key");
        return {
          key,
          url: urlOf(key),
          etag: tag(entry, "ETag") ?? "",
          size: Number(tag(entry, "Size") ?? 0),
          uploadedAt: new Date(tag(entry, "LastModified") ?? 0),
        };
      });
      const next = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextContinuationToken") : null;
      if (tag(xml, "IsTruncated") === "true" && !next) {
        // A short list read as the whole one would prune or copy too little without a word.
        throw new Error("R2 cut a listing short and gave no way to go on");
      }
      return { objects, ...(next ? { cursor: next } : {}) };
    },
  };
}
