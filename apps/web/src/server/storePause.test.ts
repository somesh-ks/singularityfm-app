import { describe, expect, it } from "vitest";
import { handleCron } from "./cron";
import { handleGenerate } from "./generate";
import { handlePodcast } from "./podcast";

describe("while the content store is paused for a move", () => {
  const env = {
    SINGULARITY_GH_TOKEN: "test-token",
    GITHUB_REPOSITORY: "owner/repo",
    CRON_SECRET: "s".repeat(64),
    SINGULARITY_STORE_PAUSED: "1",
  };
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    return new Response("{}");
  };
  const at = new Date("2026-12-26T07:00:00Z");
  const site = { env, fetch, now: () => at.getTime(), delay: async () => {} };
  const input = {
    origin: "https://play.example",
    expectedOrigin: "https://play.example",
    bodyText: JSON.stringify({ action: "delete", id: "2026-12-25-catch-up" }),
  };

  // A run started now would save after the last copy, and a delete would hide an episode that no
  // job can remove: both are lost once the site reads the other store.
  it("starts no run and deletes nothing", async () => {
    expect((await handleGenerate(input, site)).status).toBe(503);
    expect((await handlePodcast(input, site)).status).toBe(503);
    expect((await handleCron(`Bearer ${env.CRON_SECRET}`, { ...site, now: () => at })).status).toBe(
      503,
    );
    expect(asked).toEqual([]);
  });
});
