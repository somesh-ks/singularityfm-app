import { afterEach, describe, expect, it, vi } from "vitest";
import { CHART_WAIT_MS, type PodcastDeps, searchShows, trendingShows } from "./routes";
import { createSigner } from "./signing";

const feed = (id: number) => ({ id, title: `Show ${id}`, url: `https://c.example/${id}` });
const from = (first: number, count: number) => Array.from({ length: count }, (_, i) => first + i);
const shelf = (topic: string, deps: PodcastDeps) =>
  trendingShows(new URLSearchParams({ topic }), deps);

/** An index that answers a chart's lookups only when told to, and its trending list at once. */
function heldIndex(charts: Record<number, number[]>) {
  const asked: string[] = [];
  const held: (() => void)[] = [];
  const state = { hold: false };
  const deps: PodcastDeps = {
    chart: async (genre) => charts[genre ?? 0] ?? [],
    index: async (path, params) => {
      if (path === "/podcasts/trending") return { feeds: [feed(1)] };
      asked.push(params.id ?? "");
      if (state.hold) await new Promise<void>((resolve) => held.push(resolve));
      return { feed: feed(Number(params.id)) };
    },
    apple: async () => [],
    sign: createSigner("secret"),
    limit: async () => true,
  };
  const release = () => {
    state.hold = false;
    for (const go of held.splice(0)) go();
  };
  return { asked, deps, release, state };
}

// Kodus, 26 Dec: kept shows stood in line behind other charts, and a slow index grew the line forever.
describe("the line of chart lookups", () => {
  afterEach(() => vi.useRealTimers());

  it("gives a chart whose shows are kept while another chart holds every slot", async () => {
    // Genres 1489 (news) and 1402 (design).
    const { deps, release, state } = heldIndex({ 1489: from(100, 6), 1402: from(200, 10) });
    await shelf("news", deps);
    state.hold = true;
    const design = shelf("design", deps);
    const news = await shelf("news", deps);
    expect(news.body).toMatchObject({ shows: from(100, 6).map((id) => ({ id })) });
    release();
    expect((await design).body).toMatchObject({ shows: from(200, 10).map((id) => ({ id })) });
  });

  it("answers with the trending list, kept briefly, when no turn comes in time, and never asks for it later", async () => {
    vi.useFakeTimers();
    const { asked, deps, release, state } = heldIndex({
      1489: from(300, 5),
      1402: from(400, 5),
      1318: from(700, 8),
    });
    state.hold = true;
    const news = shelf("news", deps);
    const design = shelf("design", deps);
    await vi.advanceTimersByTimeAsync(CHART_WAIT_MS);
    const answer = await design;
    expect(answer.body).toMatchObject({ shows: [{ id: 1 }] });
    expect(answer.headers?.["Vercel-CDN-Cache-Control"]).toMatch(/max-age=300\b/);
    release();
    expect((await news).body).toMatchObject({ shows: from(300, 5).map((id) => ({ id })) });
    expect(asked).toEqual(from(300, 5).map(String));
    // The places that ran out hold no slot: a new chart longer than the line is still answered whole.
    const technology = await shelf("technology", deps);
    expect(technology.body).toMatchObject({ shows: from(700, 8).map((id) => ({ id })) });
  });

  // CodeRabbit, 26 Dec: a show a search had brought in was still counted as unanswered.
  it("keeps a shelf whole when a search brought its shows in while they stood in line", async () => {
    vi.useFakeTimers();
    const { deps, release, state } = heldIndex({ 1489: from(500, 5), 1402: from(600, 5) });
    state.hold = true;
    const news = shelf("news", deps);
    const design = shelf("design", deps);
    // Every slot is taken by now, so the hold is lifted for the search alone.
    await vi.advanceTimersByTimeAsync(0);
    state.hold = false;
    const apple = async () =>
      from(600, 5).map((id) => ({
        collectionId: id,
        collectionName: `Show ${id}`,
        feedUrl: `https://c.example/${id}`,
      }));
    await searchShows("show", { ...deps, apple });
    await vi.advanceTimersByTimeAsync(CHART_WAIT_MS);
    const answer = await design;
    expect(answer.body).toMatchObject({ shows: from(600, 5).map((id) => ({ id })) });
    expect(answer.headers?.["Vercel-CDN-Cache-Control"]).not.toMatch(/max-age=300\b/);
    release();
    await news;
  });
});
