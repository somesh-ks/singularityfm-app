import { describe, expect, it } from "vitest";
import { coverFile, extrasFile, parseChapters, parseCues, parseJsonTranscript } from "./files";
import { BREAKER_FAILURES, createIndexClient, newBreaker } from "./podcastIndex";
import { type ResolveBody, resolveLink } from "./resolve";
import {
  canonicalNew,
  canonicalSearch,
  type PodcastDeps,
  searchShows,
  showWithEpisodes,
  trendingShows,
} from "./routes";
import { episodeFromIndex, plainText, type ShowRow, uniqueShows } from "./shapes";
import { createSigner } from "./signing";

const sign = createSigner("test-secret");
const PUBLIC = async () => ["93.184.216.34"];
const keys = { key: "k", secret: "s" };

const appleResult = {
  collectionId: 1,
  collectionName: "Latent Space",
  artistName: "swyx",
  feedUrl: "https://api.substack.com/feed/podcast/1084089.rss",
  artworkUrl600: "https://is1.mzstatic.com/a.jpg",
};

function deps(overrides: Partial<PodcastDeps> = {}): PodcastDeps {
  return {
    index: async () => {
      throw new Error("down");
    },
    apple: async () => [appleResult],
    sign,
    limit: async () => true,
    ...overrides,
  };
}

describe("podcast routes", () => {
  it("refuses a file address our answers did not sign, so the file routes are no open proxy", async () => {
    let fetched = 0;
    const fileDeps = {
      fetch: async () => {
        fetched++;
        return new Response("x");
      },
      sign,
      resolve: PUBLIC,
    };
    const url = "https://internal.example/secret.png";
    const forged = new URLSearchParams({ u: url, s: createSigner("other")("cover", url) });
    expect((await coverFile(forged, fileDeps)).status).toBe(403);
    // A cover's signature does not open the same address as a transcript.
    const crossKind = new URLSearchParams({ k: "transcript:vtt", u: url, s: sign("cover", url) });
    expect((await extrasFile(crossKind, fileDeps)).status).toBe(403);
    expect(fetched).toBe(0);
  });

  it("stops asking a failing index for a while and searches Apple instead", async () => {
    let asked = 0;
    const index = createIndexClient({
      keys,
      breaker: newBreaker(),
      now: () => 1_000_000,
      fetch: async () => {
        asked++;
        return new Response("", { status: 503 });
      },
    });
    for (let i = 0; i < BREAKER_FAILURES; i++) await searchShows("latent space", deps({ index }));
    const answer = await searchShows("latent space", deps({ index }));
    expect(asked).toBe(BREAKER_FAILURES);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ source: "apple", shows: [{ title: "Latent Space" }] });
  });

  // The index's episode list carries no show name: the bar drew the episode's id as its title.
  it("names each of a show's episodes by the show, though the index's episode list leaves it out", async () => {
    const index = async (path: string) =>
      path === "/podcasts/byfeedid"
        ? { feed: { id: 7, title: "The Test Hour", url: "https://podcast.test/feed" } }
        : {
            items: [
              { feedId: 7, guid: "g1", title: "First", enclosureUrl: "https://podcast.test/1.mp3" },
            ],
          };
    const answer = await showWithEpisodes(new URLSearchParams({ id: "7" }), deps({ index }));
    expect(answer.body).toMatchObject({ episodes: [{ show_title: "The Test Hour" }] });
  });

  it("never keeps a failed answer at the edge, so a stale good copy is served instead", async () => {
    const failing = deps({
      apple: async () => {
        throw new Error("down");
      },
    });
    for (const answer of [
      await searchShows("latent space", failing),
      await trendingShows(new URLSearchParams({ lang: "en" }), failing),
    ]) {
      expect(answer.status).toBe(502);
      expect(answer.headers?.["Vercel-CDN-Cache-Control"]).toBe("no-store");
    }
  });

  it("gives one episode the same id in every answer, so resume and played marks find it", () => {
    const item = {
      feedId: 42,
      guid: "abc-123",
      title: "One",
      enclosureUrl: "http://cdn.example/one.mp3",
      datePublished: 1_790_000_000,
    };
    const fromShow = episodeFromIndex(item, sign);
    const fromNew = episodeFromIndex({ ...item, description: "<p>later</p>" }, sign);
    expect(fromShow?.id).toBe(fromNew?.id);
    expect(fromShow?.id).toMatch(/^pe:42:/);
    expect(episodeFromIndex({ ...item, feedId: 43 }, sign)?.id).not.toBe(fromShow?.id);
    // Audio named over http is tried over https, and says so.
    expect(fromShow).toMatchObject({
      audio_url: "https://cdn.example/one.mp3",
      audio_insecure: true,
    });
  });

  it("reads SRT and WebVTT cue times as seconds, so a skip lands where the transcript says", () => {
    const srt = "1\n00:01:02,500 --> 00:01:05,000\nBrought to you by Acme\n";
    const vtt = "WEBVTT\n\n01:02.500 --> 01:05.000\n<v Host>Brought to you by Acme\n";
    for (const text of [srt, vtt]) {
      expect(parseCues(text)).toEqual([
        {
          start_s: 62.5,
          end_s: 65,
          text: "Brought to you by Acme",
          speaker: text === vtt ? "Host" : null,
        },
      ]);
    }
  });

  it("never hands back markup from show notes or cues, even a split or escaped tag", () => {
    for (const notes of ["<scr<b>ipt>alert(1)</script>", "&lt;script&gt;alert(1)&lt;/script&gt;"]) {
      expect(plainText(notes)).not.toMatch(/[<>]/);
    }
    const [cue] = parseCues("00:00.000 --> 00:01.000\n<<i>script>alert(1)\n");
    expect(cue?.text).not.toMatch(/[<>]/);
  });

  it("keeps a show note's link addresses and an episode's kind, so the page can link and Play latest skips a trailer", () => {
    const notes = plainText(
      '<p>Sponsor: <a href="https://acme.example/pod?a=1&amp;b=2">Acme</a></p><a href="https://x.example">https://x.example</a>',
    );
    expect(notes).toContain("Acme (https://acme.example/pod?a=1&b=2)");
    expect(notes).toContain("https://x.example");
    expect(notes).not.toContain("(https://x.example)");
    const base = { feedId: 42, guid: "g", enclosureUrl: "https://cdn.example/one.mp3" };
    expect(episodeFromIndex({ ...base, episodeType: "Trailer" }, sign)?.kind).toBe("trailer");
    expect(episodeFromIndex(base, sign)?.kind).toBe("full");
  });

  it("asks the edge one question per search and per show list, however it was typed", () => {
    expect(canonicalSearch(new URLSearchParams({ q: "  Latent   SPACE " }))).toEqual(
      canonicalSearch(new URLSearchParams({ q: "latent space" })),
    );
    const now = 1_790_000_000_000;
    const a = canonicalNew(new URLSearchParams({ ids: "9,3,9", since: "1789999990" }), now);
    const b = canonicalNew(new URLSearchParams({ ids: "3,9", since: "1789999500" }), now);
    expect(a).toEqual(b);
  });
  it("keeps no empty search at the edge when Apple was busy or down, so a later search can find it", async () => {
    const empty = { index: async () => ({ feeds: [] }) };
    const busy = await searchShows("only on apple", deps({ ...empty, limit: async () => false }));
    const down = await searchShows(
      "only on apple",
      deps({
        ...empty,
        apple: async () => {
          throw new Error("down");
        },
      }),
    );
    for (const answer of [busy, down]) {
      expect(answer.status).toBeGreaterThanOrEqual(500);
      expect(answer.headers?.["Vercel-CDN-Cache-Control"]).toBe("no-store");
    }
  });

  it("drops a broken transcript or chapter entry and keeps the good ones beside it", () => {
    const good = { startTime: 0, endTime: 1, body: "Hello" };
    expect(parseJsonTranscript({ segments: [null, 7, [], good] })).toHaveLength(1);
    expect(parseChapters({ chapters: [null, { startTime: 0, title: "Intro" }] })).toHaveLength(1);
  });

  it("keeps two feeds whose addresses differ only in the path's case", () => {
    const row = (feed_url: string) => ({ feed_url, apple_id: null }) as unknown as ShowRow;
    const rows = [row("https://Feeds.example/Show.xml"), row("https://feeds.example/show.xml")];
    expect(uniqueShows(rows)).toHaveLength(2);
    expect(
      uniqueShows([row("https://Feeds.example/a/"), row("http://feeds.example/a")]),
    ).toHaveLength(1);
  });
  // Measured 27 Nov: the index's trending list shared 0 or 1 of Apple's top 25 in every topic.
  it("draws a topic's shelf from Apple's chart, as the index's own shows, so famous shows lead and open a page", async () => {
    const feeds: Record<string, unknown> = {
      "11": { id: 101, itunesId: 11, title: "Famous", url: "https://a.example/f.xml" },
      "12": { id: 102, itunesId: 12, title: "Also known", url: "https://a.example/g.xml" },
      "13": { id: 103, itunesId: 13, title: "Third", url: "https://a.example/h.xml" },
      "14": { id: 104, itunesId: 14, title: "Fourth", url: "https://a.example/i.xml" },
      "15": { id: 105, itunesId: 15, title: "Fifth", url: "https://a.example/j.xml" },
    };
    const asked: string[] = [];
    const answer = await trendingShows(
      new URLSearchParams({ lang: "en", topic: "technology" }),
      deps({
        chart: async (genre) => {
          asked.push(String(genre));
          return [11, 12, 13, 14, 15];
        },
        index: async (path, params) => {
          if (path === "/podcasts/byitunesid") return { feed: feeds[params.id ?? ""] };
          throw new Error("trending is not asked when the chart answers");
        },
      }),
    );
    expect(asked).toEqual(["1318"]);
    expect(answer.body).toMatchObject({
      shows: [{ id: 101, title: "Famous" }, { id: 102 }, {}, {}, {}],
    });
  });

  it("leads a search with Apple's order and gives its shows the index's page ids", async () => {
    const indexFeed = (id: number, title: string, itunesId: number | null) => ({
      id,
      itunesId,
      title,
      url: `https://a.example/${id}.xml`,
    });
    const answer = await searchShows(
      "the daily",
      deps({
        apple: async () => [
          { collectionId: 77, collectionName: "The Daily", feedUrl: "https://a.example/daily.xml" },
        ],
        index: async (path) =>
          path === "/podcasts/byitunesid"
            ? { feed: indexFeed(900, "The Daily", 77) }
            : { feeds: [indexFeed(1, "Daily Lunch", null), indexFeed(2, "Daily Walk", null)] },
      }),
    );
    expect(answer.body).toMatchObject({
      source: "index",
      shows: [{ id: 900, title: "The Daily" }, { id: 1 }, { id: 2 }],
    });
  });

  // Kodus, 25 Dec: Apple-only rows have no page to open, and up to 20 of them led the list.
  it("never lets a show with no page push out, or stand for, one the index has", async () => {
    const appleOnly = Array.from({ length: 20 }, (_, i) => ({
      collectionId: 5000 + i,
      collectionName: `Apple only ${i}`,
      feedUrl: i === 0 ? "http://a.example/1.xml/" : `https://b.example/${i}.xml`,
    }));
    const feeds = [1, 2].map((id) => ({
      id,
      title: `Show ${id}`,
      url: `https://a.example/${id}.xml`,
    }));
    const answer = await searchShows(
      "show",
      deps({
        apple: async () => appleOnly,
        index: async (path) => (path === "/podcasts/byitunesid" ? { feed: [] } : { feeds }),
      }),
    );
    const { shows } = answer.body as { shows: ShowRow[] };
    expect(shows.slice(0, 3).map((show) => show.id)).toEqual([1, 2, null]);
  });

  // Kodus, 25 Dec: an hour's index outage was kept as Apple's rows, none of which opens, for a day.
  it("keeps Apple's answer for minutes, not a day, when the index was down, and does not ask it again", async () => {
    let asked = 0;
    const answer = await searchShows(
      "latent space",
      deps({
        index: async () => {
          asked++;
          throw new Error("down");
        },
      }),
    );
    expect(asked).toBe(1);
    expect(answer.headers?.["Vercel-CDN-Cache-Control"]).toMatch(/^max-age=300,/);
  });

  it("still finds a show only Apple has in a minute when other searches used up Apple's ordering", async () => {
    const limit = async (bucket: string) => bucket !== "podcasts:apple-lead";
    const only = await searchShows("latent", deps({ index: async () => ({ feeds: [] }), limit }));
    expect(only.body).toMatchObject({ source: "apple", shows: [{ title: "Latent Space" }] });
    // A search the index can answer leaves those kept-back slots alone.
    const taken: string[] = [];
    await searchShows(
      "latent",
      deps({
        index: async () => ({
          feeds: [{ id: 1, title: "Latent", url: "https://a.example/l.xml" }],
        }),
        limit: async (bucket) => {
          taken.push(bucket);
          return limit(bucket);
        },
      }),
    );
    expect(taken).toEqual(["podcasts:apple-lead"]);
  });

  // Kodus, 25 Dec: seven cold shelves could send 210 calls at once and trip the breaker for everyone.
  it("asks the index for a show two charts share once, and for a few shows at a time across charts", async () => {
    // Genres 1489 (news) and 1402 (design): 20 shows each, 10 of them in both.
    const ids = (from: number) => Array.from({ length: 20 }, (_, i) => from + i);
    const asked: string[] = [];
    let under = 0;
    let most = 0;
    const shared = deps({
      chart: async (genre) => ids(genre === 1489 ? 7000 : 7010),
      index: async (_path, params) => {
        asked.push(params.id ?? "");
        under++;
        most = Math.max(most, under);
        await Promise.resolve();
        under--;
        return {
          feed: { id: Number(params.id), title: "S", url: `https://c.example/${params.id}` },
        };
      },
    });
    await Promise.all(
      ["news", "design"].map((topic) => trendingShows(new URLSearchParams({ topic }), shared)),
    );
    expect(asked).toHaveLength(30);
    expect(most).toBeLessThanOrEqual(5);
  });

  // CodeRabbit, 26 Dec: one unreadable Apple row failed a search the index had answered.
  it("gives the index's shows when Apple's answer cannot be read", async () => {
    const answer = await searchShows(
      "latent",
      deps({
        apple: async () => [null] as unknown as Record<string, unknown>[],
        index: async () => ({
          feeds: [{ id: 1, title: "Latent", url: "https://a.example/l.xml" }],
        }),
      }),
    );
    expect(answer.body).toMatchObject({ source: "index", shows: [{ id: 1 }] });
  });
});

describe("a pasted link", () => {
  const feed = (id: number, title: string) => ({
    id,
    title,
    url: `https://feeds.example.com/${id}.xml`,
  });
  // A fake index that knows two feeds, by address and by guid, and answers a search by title.
  const index = async (path: string, params: Record<string, string>) => {
    if (path === "/podcasts/byfeedurl" && params.url === "https://feeds.example.com/1.xml")
      return { feed: feed(1, "Hard Fork") };
    if (path === "/podcasts/byguid" && params.guid === "guid-2") return { feed: feed(2, "Syntax") };
    if (path === "/podcasts/byitunesid") return { feed: feed(Number(params.id), "Listed") };
    if (path === "/search/byterm")
      return { feeds: [feed(1, "Hard Fork"), feed(3, "Hard Fork Live")] };
    return { feed: [] };
  };
  const page = (body: string) => ({
    ...deps({ index }),
    resolve: PUBLIC,
    fetch: async () => new Response(body, { status: 200 }),
  });
  const ask = (link: string, body: string) =>
    resolveLink(new URLSearchParams({ link }), page(body)).then(
      (answer) => answer.body as ResolveBody,
    );

  // Prevents the one field giving up on a show the index knows by another road: a site that links
  // its feed, a feed the index files under its guid, and Spotify, whose feed is private but whose
  // page names the show.
  it("finds the show by the page's feed, the feed's guid, or the page's name", async () => {
    const site = await ask(
      "https://www.hardfork.show/",
      '<link rel="alternate" type="application/rss+xml" href="https://feeds.example.com/1.xml">',
    );
    expect(site.show?.id).toBe(1);

    const moved = await ask(
      "https://unknown.example.com/rss",
      "<rss><channel><title>Syntax</title><podcast:guid>guid-2</podcast:guid><item></item></channel></rss>",
    );
    expect(moved.show?.id).toBe(2);

    const spotify = await ask(
      "https://open.spotify.com/show/x",
      '<meta property="og:title" content="Hard Fork | Podcast on Spotify">',
    );
    expect(spotify.show).toBeNull();
    expect(spotify.name).toBe("Hard Fork");
    expect(spotify.matches.map((show) => show.id)).toEqual([1, 3]);

    // An article that links several shows names none of them: they are offered, none followed.
    const article = await ask(
      "https://blog.example.com/best-podcasts",
      '<a href="https://podcasts.apple.com/us/podcast/a/id11">A</a><a href="https://podcasts.apple.com/us/podcast/b/id22">B</a>',
    );
    expect(article.show).toBeNull();
    expect(article.matches.map((show) => show.id)).toEqual([11, 22]);

    // A name the index does not know never spends the Apple search everyone shares: an Apple row
    // has no index id to follow, so it could only be thrown away (Code review, 27 Nov).
    let appleCalls = 0;
    const unknown = await resolveLink(
      new URLSearchParams({ link: "https://open.spotify.com/show/y" }),
      {
        ...deps({ index: async () => ({ feeds: [] }) }),
        apple: async () => {
          appleCalls += 1;
          return [appleResult];
        },
        resolve: PUBLIC,
        fetch: async () => new Response("<title>Nobody Knows</title>", { status: 200 }),
      },
    );
    expect(unknown.status).toBe(404);
    expect(appleCalls).toBe(0);
    // A failing index is "try again", never "no such show" (CodeRabbit, 27 Nov).
    const down = await resolveLink(
      new URLSearchParams({ link: "https://open.spotify.com/show/y" }),
      {
        ...deps({
          index: async () => {
            throw new Error("down");
          },
        }),
        resolve: PUBLIC,
        fetch: async () => new Response("<title>Nobody Knows</title>", { status: 200 }),
      },
    );
    expect(down.status).toBe(502);
    // The same when the page cannot be read either: an OPML import retries it, not "missing".
    const unread = await resolveLink(
      new URLSearchParams({ link: "https://feeds.example.com/9.xml" }),
      {
        ...deps({
          index: async () => {
            throw new Error("down");
          },
        }),
        resolve: PUBLIC,
        fetch: async () => new Response("", { status: 503 }),
      },
    );
    expect(unread.status).toBe(502);
    // And when the feed lookup threw but the page's name, searched, matched nothing.
    const halfway = await resolveLink(
      new URLSearchParams({ link: "https://feeds.example.com/9.xml" }),
      {
        ...deps({
          index: async (path: string) => {
            if (path === "/podcasts/byfeedurl") throw new Error("down");
            return { feeds: [] };
          },
        }),
        resolve: PUBLIC,
        fetch: async () => new Response("<title>Nobody Knows</title>", { status: 200 }),
      },
    );
    expect(halfway.status).toBe(502);
  });

  // Prevents a site's feed link going unread (a ">" in its title, values without quotes), and a
  // lone find being followed while another link on the page went unanswered (Code review, 27 Nov).
  it("reads any feed link, and offers a lone find when another link went unanswered", async () => {
    const quoted = await ask(
      "https://www.hardfork.show/",
      '<link title="Subscribe >" rel="alternate" type="application/rss+xml" href="https://feeds.example.com/1.xml">',
    );
    expect(quoted.show?.id).toBe(1);
    const bare = await ask(
      "https://www.hardfork.show/",
      "<link rel=alternate type=application/rss+xml href=https://feeds.example.com/1.xml>",
    );
    expect(bare.show?.id).toBe(1);
    const partial = await ask(
      "https://blog.example.com/two",
      '<link rel="alternate" type="application/rss+xml" href="https://feeds.example.com/1.xml"><link rel="alternate" type="application/rss+xml" href="https://feeds.example.com/9.xml">',
    );
    expect(partial.show).toBeNull();
    expect(partial.matches.map((show) => show.id)).toEqual([1]);
    // Past the lookup cap: three links to one show and a fourth never asked about.
    const capped = await resolveLink(
      new URLSearchParams({ link: "https://blog.example.com/four" }),
      {
        ...deps({
          index: async (path: string, params: Record<string, string>) =>
            path === "/podcasts/byfeedurl" && params.url?.startsWith("https://one.example.com/")
              ? { feed: feed(1, "Hard Fork") }
              : { feed: [] },
        }),
        resolve: PUBLIC,
        fetch: async () =>
          new Response(
            ["one.example.com/a", "one.example.com/b", "one.example.com/c", "two.example.com/rss"]
              .map(
                (address) =>
                  `<link rel="alternate" type="application/rss+xml" href="https://${address}">`,
              )
              .join(""),
            { status: 200 },
          ),
      },
    ).then((answer) => answer.body as ResolveBody);
    expect(capped.show).toBeNull();
    expect(capped.matches.map((show) => show.id)).toEqual([1]);
  });

  // A feed address that redirects (a host move, a short link) is known to the index by where it
  // landed, not by the address pasted (CodeRabbit, 27 Nov).
  it("finds a redirected feed by the address it landed at", async () => {
    const redirected = await resolveLink(
      new URLSearchParams({ link: "https://short.example.com/hf" }),
      {
        ...deps({ index }),
        resolve: PUBLIC,
        fetch: async (input) =>
          new URL(String(input)).hostname === "short.example.com"
            ? new Response(null, {
                status: 301,
                headers: { location: "https://feeds.example.com/1.xml" },
              })
            : new Response("<rss><channel><title>Other name</title></channel></rss>", {
                status: 200,
              }),
      },
    );
    expect((redirected.body as ResolveBody).show?.id).toBe(1);
  });
});
