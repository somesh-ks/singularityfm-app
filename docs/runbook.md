# Singularity: runbook

Operations for the owner. Short, imperative, in the order you need it.

Status: commands and repository visibility checked 2026-11-10. Correct a step here when it turns out wrong. `pnpm run singularity <command>` runs the engine CLI; `--help` on any command lists its flags.

Repository: `somesh-ks/singularityfm-app` (public, D298; renamed from `knowledge-hub`, D382). Site: `play.singularityfm.app`, landing page `singularityfm.app` (D398).

---

## 1. First-time setup

Accounts for Anthropic, Google AI Studio (Gemini), TypeSafe, Exa, Firecrawl and Speechify already exist (D13 in [decisions](decisions/foundations.md)). You also need GitHub, Vercel (Hobby) and Cloudflare (DNS only).

**Cost.** About 2 USD per month, dominated by Exa. Judgments cost about 0.01 USD per run and the writer under 0.07 USD per run. Speechify, Vercel Hobby, GitHub Actions (about 120 of 2,000 free minutes) and Cloudflare DNS use free tiers. Details: `git show 91bc533:docs/plan/build-plan.md` Section 10.

**Privacy.** The site is public but unlisted: `noindex` headers, `robots.txt` disallow, no sitemap, no inbound links. Anyone with the URL can read it, and the Blob audio URLs are public. Put nothing in a digest that you would not show a stranger who has the link.

Never paste a key into chat. The agent cannot read `.env`; keep it that way.

### 1.1 Prerequisites

1. Install Node 24 (`.nvmrc` pins the version). Node 25 and later ship without Corepack: run `npm install -g corepack` first.
2. Run `corepack enable` once (it gives you the pnpm version `package.json` pins), then from the repository root run `pnpm install --frozen-lockfile`.
3. Log in to GitHub: `gh auth login`.
4. Optional: log in to Vercel (`pnpm --filter @singularityfm/web exec vercel login`) to use the CLI for the Blob store or env checks. Creating the project needs only the dashboard.

### 1.2 Create `.env` and add the service keys

1. Copy the template: `cp .env.example .env`. `.env` is gitignored.
2. In an editor, fill in the keys below. Leave a value empty to skip it: the script sends only non-empty values, and the engine uses its defaults for `SPEECHIFY_VOICE_ID` (`geffen_32`).

| Name | Where to get it |
| --- | --- |
| `ANTHROPIC_API_KEY` | Anthropic console. Create a key used only for this project; it serves Claude Sonnet and Haiku |
| `ANTHROPIC_ADMIN_KEY` | Anthropic console, Settings, Admin keys (optional: the Costs page reads Anthropic's bill with it, D183; Vercel only) |
| `TYPESAFE_API_KEY` | console.typesafe.ai |
| `EXA_API_KEY` | Exa dashboard |
| `FIRECRAWL_API_KEY` | Firecrawl dashboard |
| `GEMINI_API_KEY` | Google AI Studio (optional: YouTube transcription, topic emoji backup on Vercel) |
| `SPEECHIFY_API_KEY` | Speechify API console |
| `SPEECHIFY_VOICE_ID` | Plain configuration, no secret |
| `BLOB_READ_WRITE_TOKEN` | Section 1.5 |
| `SINGULARITY_GH_TOKEN`, `GITHUB_REPOSITORY` | Section 1.7 (named so because GitHub refuses secret names that start with `GITHUB_`) |
| `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET` | You choose them; the command center's sign-in (section 1.4a). Sent to the admin project; the secret also goes to the reader (its `/api/costs` and `/api/health` verify the session, D257) |
| Models | Not env vars: `config/models.json` routes each step (Section 1.3) |

### 1.3 Pick the writer model

Models are not chosen in `.env` or Settings. `config/models.json` lists, per step, an ordered chain of model families (jev, claude-sonnet, claude-haiku, gemini-flash, gemini-flash-lite, gemini-hydrogen; never Opus, Gemini Pro or Nebius). At run start the engine lists each provider's models and uses the newest of each family (Hydrogen has no version in its id, so it always uses its config id); `fallback_id` is used when listing fails and `pin` forces an id. Jev is the exception: its id is fixed in code (`DEFAULT_JEV_MODEL`, `judge/jev.ts`), so that cached judgements stay valid, and the `jev` entry only names it in the run log. With `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` in `.env`:



3. Compare candidates before trusting one. This calls Jev and the routed models with your keys and costs a few cents:

```bash
pnpm run singularity eval --yes --only bakeoff --models <id>,<id>
```

### 1.4 Create the Vercel project

Vercel deploys through its GitHub integration (D25). No Vercel token is needed in GitHub or `.env`.

1. In the Vercel dashboard, choose Add New, Project, and import the GitHub repo `singularityfm-app`. Name the project `knowledge-hub` (the Vercel project kept its name when the repo was renamed, D382); the production branch is `main`.
2. Set Root Directory to `apps/web`. Leave "Include source files outside the Root Directory" on (the default). `apps/web/vercel.json` already sets the install, build and ignore commands.
3. Add the two Vercel environment variables (`SINGULARITY_GH_TOKEN`, `GITHUB_REPOSITORY`) in section 1.9, or by hand in the dashboard.
4. The engine commits nothing to git (D300), so no engine job needs a commit author. A merge to `main` still deploys only if its author is the account that owns the team, and the GitHub login connected to Vercel must be that account.

### 1.4a Create the admin project (D224)

The command center is a second Vercel project, `singularity-admin`, built from its own private repository, `somesh-ks/singularityfm-admin` (D382), with Root Directory empty. Production Deployment Protection off (the app gates itself). It answers at `admin.singularityfm.app` (D397); its own `vercel.json` proxies `/api/health` and `/api/costs` to the reader, and the reader's `apps/web/vercel.json` redirects old `/admin` links there. Set `ADMIN_PASSWORD` (a long random password) and `ADMIN_SESSION_SECRET` (a random string of 32 or more characters) in `.env`; `pnpm run secrets:push` sends them to this project once a checkout of the admin repository is linked (`pnpm exec vercel link` inside it; the script looks in `../singularityfm-admin` or `SINGULARITY_ADMIN_DIR`), or add them by hand under the project's Environment Variables (Production). Until both exist the app answers 503 to everyone. The Experiments switches (D249) also need `DATABASE_URL` and `SINGULARITY_CONFIG_STORE=postgres` on this project, the same values the reader has (Production); without them the page shows the last deploy and its switches stay still.

The design guide is a third project, `singularity-design-system`, built from the design system repo (Root Directory `apps/design`, D382). It answers at `design.singularityfm.app` (D397); the reader redirects old `/design` links there.

### 1.4b The contracts package's trusted publisher (D382)

`@singularityfm/contracts` carries the store readers and the admin session cookie to the admin repository as compiled JavaScript. `contracts.yml` publishes it, with no token, once npm trusts that workflow:

1. On https://www.npmjs.com/package/@singularityfm/contracts/access (or the org's package settings before the first version), add a Trusted Publisher: GitHub Actions, owner `somesh-ks`, repository `singularityfm-app`, workflow `contracts.yml`, no environment.
2. npm marks it pending until a publish from that workflow validates it, within two days. A publish from your own machine does not count. Run the `contracts` workflow (Actions, then Run workflow on `main`) when the current version is not on npm yet, or merge a version bump.

After that, a version bump in `packages/contracts/package.json` publishes on merge.

### 1.5 Create the Blob store

1. In the Vercel dashboard, open Storage and create a Blob store (or run `vercel blob store add`).
2. Set the access to public.
3. Connect the store to the project. This also injects the token into Vercel.
4. Copy the `BLOB_READ_WRITE_TOKEN` value Vercel shows for the store into `.env`.

### 1.5a The weekly config snapshot

Nothing to create. The `snapshot` workflow copies the config store into the `config_snapshots` table of the same Neon database every Sunday and keeps eight (D300). It uses the `DATABASE_URL` secret the other jobs already have.

1. Run the `snapshot` workflow once by hand and check that its log says `snapshot config-snapshots/<date>.json`.
2. To restore, `.env` needs `DATABASE_URL` and `SINGULARITY_CONFIG_STORE=postgres`. Run `pnpm run singularity config restore --latest --force`. It overwrites newer edits, so run it only when the store has lost its rows.
3. The table lives in the same database, so it does not help if the database itself is lost. For that, `pnpm run singularity config snapshot --out <file>` makes a copy on your machine; restore it with `--file <file>`.

### 1.6 Add the domains

`singularityfm.app` is registered with Vercel and uses Vercel's nameservers, so adding a domain to a project needs no DNS record.

1. Project `singularityfm-app`, Domains: add `play.singularityfm.app` (the player) and `singularityfm.app` (the landing page, D398), and `www.singularityfm.app` redirecting to `singularityfm.app`. One project serves both: `apps/web/vercel.json` rewrites `/` on `singularityfm.app` to the landing page and redirects its other paths to the player.
2. Project `singularity-admin`, Domains: add `admin.singularityfm.app`. Project `singularity-design-system`: add `design.singularityfm.app`.
3. Wait until Vercel marks each domain valid. Vercel issues the certificates.

### 1.6a Get the Podcast Index key

1. Sign up at https://api.podcastindex.org/signup; the key and secret arrive by email.
2. Put them in `.env` as `PODCAST_INDEX_API_KEY` and `PODCAST_INDEX_API_SECRET`. Section 1.9 sends them to Vercel; until then the podcast routes (D396) answer 503.

### 1.7 Create the GitHub token

1. In GitHub, open Settings, Developer settings, Fine-grained personal access tokens.
2. Create a token with resource owner `somesh-ks`, access to the `singularityfm-app` repository only, and these repository permissions: Actions read and write, Variables read and write, Contents read. Nothing else.
3. Set an expiry and record it in section 6.
4. Put the token in `.env` as `SINGULARITY_GH_TOKEN`. Set `GITHUB_REPOSITORY=somesh-ks/singularityfm-app`.

### 1.8 No passphrase

The site has no passphrase (D160): anyone who opens it can start runs and narration inside the caps. If `GENERATE_PASSPHRASE_HASH` is still set in Vercel or `.env`, delete it; nothing reads it.

### 1.9 Send the secrets

Run this after sections 1.2 to 1.8. The Vercel part needs the project from section 1.4 and a Vercel login (`pnpm --filter @singularityfm/web exec vercel login`); otherwise add the three Vercel variables in the dashboard.

1. Preview: `pnpm run secrets:push --dry-run`.
2. Send: `pnpm run secrets:push`. Use `--only github` or `--only vercel` to send one side.
3. The script reads `.env` and sends each non-empty value to GitHub Actions secrets, GitHub Actions variables or the Vercel production environment, with the value on stdin. It prints names and results, never values. Which name goes where is in `scripts/pushSecrets.ts`.
4. Check the names arrived:

```bash
gh secret list -R somesh-ks/singularityfm-app
gh variable list -R somesh-ks/singularityfm-app
```

For the Vercel side, open the project's Settings, Environment Variables in the dashboard (or run `pnpm --filter @singularityfm/web exec vercel --cwd ../.. link` once, choose the existing `singularityfm-app` project, then `pnpm run vercel:env-list production`).

### 1.10 Check the setup

Run `pnpm run singularity doctor --online`. It checks Node, git, config, state and key names, then makes authenticated requests: the Anthropic and Gemini model lists must answer, Jev answers a trivial question, Exa answers one search (about 0.007 USD), Firecrawl reports credits, Speechify lists the voice id, Vercel Blob accepts a list call and the site's GitHub token opens the repository and reads Actions variables (with its expiry; write access cannot be tested). Fix every `fail` and read every `warn` before going on.

### 1.11 Push `main` and deploy

1. Push the code: `git push origin main`. The workflows must be on the default branch before `gh workflow run` can start them.
2. The push starts a Vercel build and deploy; `ci.yml` ran on the pull request (D148). Vercel does not wait for `ci.yml`, so a failing check does not stop a deploy. To audio-process by hand, run `gh workflow run audio.yml -R somesh-ks/singularityfm-app`.
3. Watch the checks: `gh run watch -R somesh-ks/singularityfm-app`. Watch the deploy in the Vercel dashboard. This is the first live build of the `apps/web` workspace through the Git integration, so read any build error there.
4. Open `https://play.singularityfm.app`. With no digest yet it shows "No briefings yet".

### 1.12 First manual run

```bash
gh workflow run run.yml -R somesh-ks/singularityfm-app -f mode=on-demand
gh run list -R somesh-ks/singularityfm-app --workflow run.yml --limit 1
gh run watch <run id> -R somesh-ks/singularityfm-app
```

Add `-f dry_run=true` to run every stage with nothing written or pushed. It still spends API credit. A real run commits `chore(digest): <date>`, then Vercel deploys the text within minutes. `audio.yml` narrates, uploads and pushes the timeline, and a second Vercel deploy adds the audio, so the player shows no audio until then. If the outcome is `nothing`, the first window was quiet; run again with `-f since=<date>` for a wider window.

### 1.13 First-run checklist for the iPhone

Do this on the current iOS, once a digest with audio is live. Note the iOS version for any failure.

1. Open the site in Safari. Tap Share, then Add to Home Screen. Open the app from the home screen: it runs full screen.
2. Open the latest briefing and tap play. Lock the phone. The lock screen shows one track, "Singularity", with the cover. Check play, pause, the 15 second skips, previous and next item, and that the scrubber moves.
3. On the lock screen, drag the scrubber, then unlock and tap another item's play button. Seeking must work; if only seeking fails, it is the Blob Range risk (`git show 91bc533:docs/plan/build-plan.md` Section 14).
4. Flip the silent switch. Narration keeps playing; interface sounds go quiet. Flip it back and open Settings: the switch and volume control the sounds.
5. Change the speed, rotate the phone, and trigger a notification or call during playback. After a call the player offers to resume and does not start by itself.
6. Switch to airplane mode and relaunch: the last briefing opens and the banner says you are offline.
7. Open Regenerate and tap the comments field: the page must not zoom. Do not run Generate yet unless you want a second digest.

---

## 2. Daily operation

Nothing to do on most days.

- A scheduled run starts in the hour chosen in Settings, Schedule (07:00 to 07:59 Stockholm time by default): Vercel Cron calls `/api/cron/run` every hour, and in that hour it dispatches `run.yml` when the gate says something is due (D61). A regular digest is due every second day, and a weekly digest follows on Sundays. GitHub's own schedule still fires, hours late, as a fallback that ends gated once the briefing exists.
- The trigger needs `CRON_SECRET` on Vercel: a random value of 16 or more characters in `.env` (for example `openssl rand -hex 24`), sent with `pnpm run secrets:push --only vercel`. Vercel sends it with every cron call, and the route refuses calls while it is missing. To check, open the project's Cron Jobs page in the Vercel dashboard: each call's log line says whether it dispatched.
- The digest lands as a `chore(digest): <id>` commit, and the site updates within minutes.
- GitHub emails you when a scheduled run fails. That is the only notification (D11).
- Read the briefing at `play.singularityfm.app`, installed to the iPhone home screen.
- Once a week, run `/learn` with one sentence about what the last digests got wrong (section 9).

Monthly:

1. Run `pnpm run singularity status` and read the failing sources. Fix or drop any that fail five runs in a row.
2. Check balances: Anthropic and Gemini balances, Exa, Speechify characters (`state/usage-<month>.json` in the content store, or `state/usage.json` without Blob, D339), the TypeSafe console, Vercel Blob usage.
3. Check the token expiry dates in section 6.

---

## 3. What each workflow does

| Workflow | Starts when | Does |
| --- | --- | --- |
| `run.yml` | Dispatched by `/api/cron/run` in the schedule's hour, its own hourly schedule as a late fallback, or on demand | Runs the engine stage by stage (Gate, Fetch, Judge, Write, Validate), commits the digest and state (Commit) as the owner identity, then calls `audio.yml` when a digest was published or a digest from the last 7 days still lacks audio |
| `audio.yml` | Called by `run.yml`, or on demand | Checks out `main`, runs `singularity publish --prune 120` (Audio: narrates digests that lack audio, uploads to Blob, prunes, then commits the usage counter as the owner, and saves the timelines to the content store). It loads the store first and saves after (D300) |
| `ingest.yml` | Three times a day, or on demand | Runs `singularity ingest` (D233): reads the free sources and saves each new story's text to Blob and Neon. Reads the config store; commits nothing; spends no paid call |
| `ci.yml` | A pull request | Runs typecheck, lint, tests and the build when code changed, always gitleaks and the audit, and both browser suites for some paths (D148). It does not deploy |
| `branches.yml` | A pull request closing, daily, or on demand | Deletes the head branch of a closed pull request, and daily every branch whose pull requests are all closed (one with an open pull request, or none, stays). With the `NEON_API_KEY` secret and `NEON_PROJECT_ID` variable it also deletes Neon `preview/*` branches whose git branch is gone and keeps the newest two |
| `podcast.yml` | The app's Catch up, Regenerate and Delete, or on demand | Writes, regenerates or deletes one episode and saves it to the content store (it loads the store first and saves after the commit, D300); the commit does not deploy (D199). Has its own queue (`singularity-podcast`), so an episode and a digest can run at the same time |
| `content.yml` | After `run`, `podcast` or `audio`, or on demand | Tells the browsers waiting on a run that it ended (`singularity push notify`, D284). It copies nothing: each job saves its own digests and episodes to the content store (D300). It also purges the pages from the edge (D318), 55 s after the run's last Save content step. |
| `health.yml` | Daily, or on demand (drill) | Runs `singularity health`; a fault opens one `health` issue and heals a missed run once, warnings go to one `health-warnings` issue on Mondays ([hardening](engineering/hardening.md)). A drill proves the healing path without a real fault |
| `smoke.yml` | After each production deploy and every three hours | Asks the live site five read-only questions (server, settings, GitHub token, home page, Library); a failure opens or comments on one `smoke` issue and the next pass closes it (D159) |
| `browser.yml` | A push to `main` that changes the site, nightly, or called by `ci.yml` | Runs the two browser suites, the only checks that see CSS and layout (D148). Red check: [delivery failures](engineering/delivery-failures.md) |
| `design-system.yml` | A pull request that touches the design system | Checks the `design-system` label and that a labelled PR holds only the system, the code that calls it, the guide and docs (D254). Reads the diff only |
| `episode-eval.yml` | The `eval` label on a pull request, or on demand | Scores the episode fixtures with Jev and Sonnet, before and after a writer prompt change (D180). Paid calls, so only on request |
| `automerge.yml` | After `ci.yml` passes | Squash-merges a Dependabot pull request; anything else waits for you. Its token cannot merge a pull request that edits `.github/workflows`: merge those by hand |
| `seed.yml` | By hand only | Seeds the config store from the committed config with the `DATABASE_URL` secret; dry run by default (section 11) |

Vercel itself builds every push to `main`, except pushes that touch nothing the site reads (`state`, `config`, docs and `.github`). A published digest therefore deploys twice: the text first, then the audio.

Other branches do not deploy (`git.deploymentEnabled` in `apps/web/vercel.json`, and in the admin repository's `vercel.json`), except ones named `preview/<name>`: push a branch under that name when you want a preview URL. Every preview made Neon's Vercel integration create a database branch, and on 2026-10-22 the free plan's branch limit filled and every preview failed ("Branch limit reached"). `branches.yml` removes what is left.

Every `run.yml` run ends in one outcome:

| Outcome | Meaning | What to do |
| --- | --- | --- |
| `published` | A digest was written and committed | Nothing |
| `gated` | A regular digest is not due yet | Nothing. Use an on-demand run if you want one now |
| `nothing` | Fewer than three items cleared the bar | Nothing. The site shows no notice; the home page keeps the latest podcast. |
| `failed` | A stage failed | Read the run (section 5). The window and seen list are untouched, so a rerun loses nothing |

---

## 4. Run on demand

Pick one. Each starts `run.yml` with `mode=on-demand`, which skips the gate.

1. **Site button.** Open the Generate sheet and watch the progress steps. Limits: one new on-demand run per 6 hours and three per 24 hours, counting runs started any other way. A regeneration of an existing podcast has no daily limit of its own, only a ceiling of 25 runs a day of the workflow: each podcast takes three (D212).
2. **GitHub CLI.**

```bash
gh workflow run run.yml -R somesh-ks/singularityfm-app -f mode=on-demand
gh run list -R somesh-ks/singularityfm-app --workflow run.yml --limit 1
gh run watch <run id> -R somesh-ks/singularityfm-app
```

Other inputs on `run.yml`: `mode` (`on-demand`, `scheduled`, `weekly`), `force`, `since` and `dry_run`. From a clone, `/digest` runs it locally, in agent mode, or remotely.

A second run on the same day writes `YYYY-MM-DD-2`. It never overwrites a digest.

---

## 5. Read a failed run

1. Find the run: `gh run list -R somesh-ks/singularityfm-app --workflow run.yml --limit 5`.
2. Show the failing step: `gh run view <run id> -R somesh-ks/singularityfm-app --log-failed | head -n 60`.
3. Read the job summary on the run page. It lists counts and source status only.
4. Match the failing step:

| Step | Usual cause | Fix |
| --- | --- | --- |
| Fetch | The network is down or every source failed. One failing source is logged, not fatal | Rerun. Check `singularity status` for sources failing repeatedly |
| Judge | Both judges were unavailable, so most of the pool went unjudged. A Jev failure alone falls back to the Haiku or Flash-Lite judge | Section 8.4 |
| Write | a model not found, key rejected, the token budget aborted the run, or extraction or the writer was down | Section 8.3 |
| Validate | A digest-level validation error, named in the log. Too few surviving items is not a failure: the outcome is `nothing` | Read the log, then rerun |
| Commit | The write guard refused a path outside the command's list, or the push conflicted three times | A guard refusal is a bug: open an issue with the log. For a conflict, pull and rerun |
| `audio.yml`: Audio | A refused commit or a push that failed after three rebase retries. A failed narration, a missing key or a failed prune is only a warning | Section 8.2 |
| Vercel deploy (not a workflow step) | A build error, or a skipped or blocked deploy; read it in the Vercel dashboard | Section 8.5 |

5. Rerun only the failed jobs: `gh run rerun <run id> -R somesh-ks/singularityfm-app --failed`.

Logs redact known key patterns. If you see a key in a log anyway, revoke it first, then rotate it (section 6).

---

## 6. Rotate keys

Rotate on a schedule, after any suspected leak, and before expiry. If a key appears in chat, a log or a commit, revoke it first, then replace it.

1. Create the new key at the service. Delete the old one after the new one works.
2. Edit the value in `.env`.
3. Run `pnpm run secrets:push`.
4. If the value feeds Vercel (`SINGULARITY_GH_TOKEN`, `GITHUB_REPOSITORY`), redeploy from the Vercel dashboard (Deployments, Redeploy on the latest production deployment). Vercel applies new environment values only to new deployments.

| Key | Rotate at | Used by |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Anthropic console | Story and script writers, Haiku fallbacks |
| `TYPESAFE_API_KEY` | console.typesafe.ai | Jev judge and grounding check |
| `EXA_API_KEY` | Exa dashboard | Discovery |
| `FIRECRAWL_API_KEY` | Firecrawl dashboard | Extraction, Alexandria facts, YouTube transcripts (D165) |
| `GEMINI_API_KEY` | Google AI Studio | YouTube transcription fallback, topic emoji backup (also sent to Vercel) |
| `SPEECHIFY_API_KEY` | Speechify API console | Audio |
| `BLOB_READ_WRITE_TOKEN` | The Blob store's settings in Vercel | Audio upload and prune |
| `SINGULARITY_GH_TOKEN` | GitHub, Fine-grained personal access tokens | Generate button, workflow dispatch, reads and cancels, Actions variable writes, the scheduled dispatch (`/api/cron/run`) |

Track expiry here. Fill the dates when you create each token and set a calendar reminder two weeks before.

| Token | Created | Expires | Renew by |
| --- | --- | --- | --- |
| `SINGULARITY_GH_TOKEN` | | | |
| `VERCEL_TOKEN` (optional, the audio workflow's CLI fallback) | | | |

When `SINGULARITY_GH_TOKEN` expires, the Generate button stops working ("The server ran into a problem, so no briefing was started. Error ref ...") and `/api/cron/run` can no longer start the on-time scheduled run; GitHub's own schedule remains a fallback, so a briefing may come late. `run.yml` itself uses the built-in workflow token. `VERCEL_TOKEN` is optional: the audio workflow's Vercel CLI fallback uses it when `BLOB_READ_WRITE_TOKEN` is absent, so track its expiry here when you set one.

---

## 7. Prune audio

Vercel Hobby holds 1 GB of Blob storage. A four-minute digest is about 4 MB at the engine's 128 kbps default, so audio uploaded more than 120 days ago is deleted.

- `audio.yml` calls `singularity publish --prune 120`, and the prune itself runs on Sundays (UTC), because listing `audio/` costs Blob operations. A scheduled run at 03:17 UTC on Sundays makes sure it happens even in a week with no publish.
- To prune now, run `gh workflow run audio.yml -R somesh-ks/singularityfm-app -f prune_now=true`.
- A pruned digest keeps its text, its timeline and its `audio` field. Its player reports that the audio is not available.
- Check usage in the Vercel dashboard under Storage. If usage nears 1 GB, shorten the retention in `audio.yml`.

---

## 8. Troubleshooting

### 8.1 A digest did not arrive

1. Run `pnpm run singularity status`. A regular digest is due every second day, so a quiet day can be correct (`gated`).
2. Check the last runs: `gh run list -R somesh-ks/singularityfm-app --workflow run.yml --limit 5`.
3. No run at 07:13: GitHub can delay or drop scheduled runs. The next daily trigger widens the window, so nothing is lost. Start an on-demand run to get it now.
4. Run exists but the outcome is `nothing`: fewer than three items cleared the bar. Normal on a quiet day.
5. Outcome is `failed`: read the run (section 5).
6. Workflow disabled: `gh workflow list -R somesh-ks/singularityfm-app --all`. Enable it with `gh workflow enable run.yml -R somesh-ks/singularityfm-app`.

### 8.2 Audio is missing

1. The page says "Audio is still being prepared": the text digest published but speech failed (D23). Run `gh workflow run audio.yml -R somesh-ks/singularityfm-app`. `singularity publish` retries every digest whose `audio` is null.
2. Still failing: check the month's count in `state/usage-<month>.json` with Blob, or `state/usage.json` without (health reports it). The engine stops at 90 percent of the monthly Speechify allowance (`SPEECHIFY_MONTHLY_CHARS`, default 500,000). Wait for the next month or raise the plan.
3. A recent digest points at a deleted Blob file: delete its `.audio.json`, set `audio: null` in the digest frontmatter, commit, then run `audio.yml`.
4. An old digest has no working player: its audio was pruned. That is expected (section 7).
5. Playback starts but seeking fails on iPhone only: this is the Blob Range risk (`git show 91bc533:docs/plan/build-plan.md` Section 14). Record the iOS version and report it.

### 8.3 A model id changed or was retired

Models are resolved at run start from the providers' lists. Symptoms: the run log warns "A model failed; falling back" with `model_not_found`, or `singularity models` shows a family on its fallback id. Run `pnpm run singularity models`, then set `pin` or `fallback_id` for that family in `config/models.json`.

### 8.4 Jev is unavailable

1. A 429 or 529 means rate limit or an outage. The engine retries with backoff, then the routed fallback judge answers the items Jev could not. The run log warns when it does.
2. A 401 means the key was revoked or expired. Rotate `TYPESAFE_API_KEY` (section 6).
3. With `TYPESAFE_API_KEY` unset, the routed fallback judge answers alone and grounding runs on the routed models (`config/models.json`); with none of their keys either, the digest is `verified: false`.
4. If Jev stays down for days, check the TypeSafe console for status, balance and version retirements. The fallback judge is less calibrated, so scores shift. Revalidate thresholds with `singularity eval --yes --only judges,grounding` before trusting them again.

### 8.5 The site did not update

1. Open the project's Deployments in the Vercel dashboard and read the latest deployment. After a run concludes, the site updates when Vercel finishes, usually a minute or two.
2. No deployment appeared, or it says blocked: check that the GitHub login connected to Vercel is the account that owns the team, and that the merge's author is that account.
3. A deployment shows as skipped (Canceled by Ignored Build Step): the push touched nothing the site reads, which is expected for `state`, `config`, docs and `.github`. A push that did touch code is also skipped while it waits for the batch: five merges, three hours, or `[deploy]` in a commit since the last deploy (D375, `scripts/deploy-batch.sh`). The three hours are judged on a push and by `deploy-due.yml` every hour, which starts the Deploy Hook in `VERCEL_DEPLOY_HOOK_WEB` once per due commit (D389); with that secret unset, a lone merge waits for the next push or a `[deploy]`; `site_behind` warns only after six hours. To ship a merge at once, merge with `[deploy]` at the end of the PR title; for one already made, ask any session to merge a one-line docs change titled `docs: deploy now [deploy]`. If a code push stayed skipped past the batch, check the `ignoreCommand` in `apps/web/vercel.json`; `singularity health` warns `site_behind` when this happens, and faults (the `health` issue) once the oldest commit the site lacks is a day old (D159). Vercel refuses an `ignoreCommand` over 256 characters (the whole deploy fails), so keep it short. `health` warns `deploy_rate` at 70 deployments in 24 hours and faults at 80 (D247, D360): on Pro a finished build can bill minutes, so find the project that builds more than merges explain.
4. A build error about missing packages or paths: check Root Directory is `apps/web`, "Include source files outside of the Root Directory" is on, and the `installCommand` in `apps/web/vercel.json` runs `pnpm install --frozen-lockfile` from the repository root.
5. `play.singularityfm.app` shows an old page but the deploy succeeded: wait a minute, then hard refresh. The domain uses Vercel's nameservers, so check its status under the project's Domains.

### 8.6 The Generate button fails

| Message | Cause | Fix |
| --- | --- | --- |
| "Generate is on cooldown. Try again in ..." or "Generate has reached its limit for today. Try again in ..." | One run in 6 hours, or three in 24 hours | Wait. Runs started by `gh` or the skills count too |
| "The server ran into a problem, so ... Error ref 3f9a1c." (Create, Generate, Regenerate, Delete, saving settings) | The function answered but could not do the job: a Vercel variable is missing or malformed, or GitHub refused the dispatch (expired or under-privileged token) | Search the Vercel function logs for `ref 3f9a1c`: the lines name the missing variable or GitHub's answer. Then fix the variable, or rotate `SINGULARITY_GH_TOKEN` (section 6) |
| "The server crashed before it could answer ..." | The function failed before it ran (a broken deploy, a missing native binary) or threw | Open the deployment's function logs in Vercel; redeploy or roll back. A thrown error is logged as `[api/...] [ref ...] crashed:` |

---

## 9. Add a source and teach the taste model

### 9.1 Add a source

1. Add a row to `config/sources.md` under the right category.
2. Run `pnpm run singularity sources import`. It rebuilds `config/sources.json` from the list, keeping what discovery already found. The new source's id is its name in lowercase with hyphens.
3. Run `pnpm run singularity sources discover --only <id>`. It finds and verifies the feed. A site with no feed becomes a Firecrawl scrape source.
4. Run `pnpm run singularity sources check --only <id>` and confirm the source answers.
5. Commit both files as `feat(sources): add <name>` and push. Bot runs cannot change `config/`, so this is always a manual commit.

### 9.2 Teach with `/learn`

1. In the repository, run `/learn` with one sentence, for example "more shaders, less VC funding".
2. Read the diff. The change is bounded: at most 0.05 per weight and 0.15 in total per call.
3. Accept it. The skill applies it through `singularity learn --apply`, which writes the config store (D296); nothing is committed.
4. The next run uses the new weights. Cached judgments are re-scored with no new calls.

Do not edit the preferences by hand. To undo, apply the opposite patch.

---

## 10. Restore from git

Git holds the code, state and docs. It does not hold secrets (`.env`, GitHub secrets, Vercel variables), the owner's config (the config store, section 11), or digests, episodes and audio (the content store in Vercel Blob, D300).

| Situation | Steps |
| --- | --- |
| A bad digest | Delete it in the app (or run `delete` on `run.yml`) and run again. It is no longer in git, so a revert does not bring back an older one |
| A bad edit to one file | `git checkout <sha> -- <path>`, commit, push |
| Laptop lost | Clone `https://github.com/somesh-ks/singularityfm-app.git`, run `pnpm install --frozen-lockfile`, recreate `.env` from the services (reissue keys if needed), run `pnpm run secrets:push` only if the stores lost their values |
| GitHub repository lost | Any clone is a full copy. Create a new repository, push, then repeat section 1.9 and update `GITHUB_REPOSITORY` |
| Audio lost | Digests are in the content store, not git. Run `content pull`, delete the digest's `.audio.json` locally, set `audio: null` in its `.md`, then `content put <path of the .md>` and `content remove <path of the .audio.json>` (in that order, so a failure between them never leaves a digest pointing at a missing file), and run `audio.yml`. It regenerates at a cost in Speechify characters |
| Vercel project lost | Repeat sections 1.4 to 1.6 and 1.9, then push to `main` or redeploy from the dashboard |

### 10.1 Moving digests out of git (D300 step 2b, once)

Do this once, around the merge of the pull request that stops git holding `Digests/` and `Podcasts/`.

1. Before the merge, on a checkout of `main` with `BLOB_READ_WRITE_TOKEN` in `.env`: `pnpm run singularity content sync`. It prints how many files it uploaded; run it again and it should say 0 uploaded. This makes the store match git one last time.
2. Merge the pull request. It edits `run.yml`, `podcast.yml`, `audio.yml`, `health.yml` and `content.yml`, which only you can merge.
3. Run `run.yml` once with `dry_run` and check its log: `Load content` ends with `N pulled`, and `Save content` ends with `0 uploaded` or the files the run changed.
4. After the next real daily, check that the digest page shows it and that the Vercel build log has a `content pull` line with `already here` or `pulled`.

If a job fails at `Load content`, nothing was changed: the store was not reachable or has no manifest. For a bad token or a network error, fix it and rerun. A store with no manifest has never been synced: run `content sync` once from a checkout of `main` that still holds the digests (10.1). The daily digest is saved before its git commit, so a failed save fails the `Commit` step with nothing committed, and a rerun makes the digest again. If `Save content` fails after a successful commit, the runner is discarded and a rerun does not repeat that push: the site shows the older state files until the next run, and an episode or a deletion must be asked for again in the app. The pending files are not kept as a workflow artifact, because artifacts of this public repository are public (D298).

---

## 11. The config store (D149)

The owner's config (sources, topics, queries, preferences, schedule, structure, writer, profile, source suggestions) lives in Neon Postgres and not in git (D296); `config/examples/` holds public defaults. A settings edit is saved to the store and shows on every device within about a second, with no workflow and no rebuild. The store is on only where `SINGULARITY_CONFIG_STORE=postgres` is set beside `DATABASE_URL`: `DATABASE_URL` alone never turns it on.

### 11.1 Switch on

1. The workflows already pass the store to the engine: `run.yml`'s Gate step and `podcast.yml`'s Podcast step read `DATABASE_URL` (secret) and `SINGULARITY_CONFIG_STORE` (variable); either one unset leaves the run with no config, and with no files it stops (D296).
2. GitHub secret `DATABASE_URL`: the Neon connection string (Vercel → Storage → the Neon database → Connect; `vercel env pull` writes `[SENSITIVE]` for a hidden value, which is not the string). Settings → Secrets and variables → Actions → New repository secret, or `pnpm run secrets:push --only github` from `.env`.
3. Seed from a laptop: `DATABASE_URL` in `.env`, then `pnpm run singularity config pull` (the examples), edit them, `pnpm run singularity config seed --dry-run` and `pnpm run singularity config seed`. It never replaces a row. The `seed` workflow reads `main`, which no longer holds the files (D296), so it writes no document; it still creates the shared rate-limit table (D150).
4. Production's store is already seeded and holds the live copy, so there is nothing to refresh. A new store starts from step 3.
5. Make sure no edit is waiting before step 6.
6. GitHub variable: Settings → Secrets and variables → Actions → Variables → `SINGULARITY_CONFIG_STORE` = `postgres`.
7. Vercel: Project → Settings → Environment Variables → `SINGULARITY_CONFIG_STORE` = `postgres` for Production. Check that `DATABASE_URL` is set for Production too. On 2026-10-23 it was not: the Neon integration was connected with the `NEON_` prefix (`NEON_DATABASE_URL` and friends), which nothing reads, so the store and the shared rate counter (D150) have never run in production. Either set the integration's prefix to none (Storage → the Neon database → Settings) or add `DATABASE_URL` by hand with the pooled connection string.
8. Redeploy (Deployments → the latest → Redeploy): the pages read the switch when they are built.
9. Check: `https://play.singularityfm.app/api/config` answers 200 with `"ops":[]`; change a weight on the phone and reload the same page on the laptop: it shows the new weight. The next run's log says `config store: files current` or names the files it copied.

### 11.2 Fork or local checkout

The files are not in git, so a fresh checkout has none. `pnpm run singularity config pull` fills `config/`: with `DATABASE_URL` and `SINGULARITY_CONFIG_STORE=postgres` in `.env` it copies the stored documents, and without them it copies `config/examples/`. The site's build runs it first (`apps/web` `prebuild`). To start a store of your own, pull the examples, edit them, then `pnpm run singularity config seed`.

If the database is down while the store is on, pages show the build's copy and an edit answers "unavailable" and stays pending on the page. A run, a podcast, an ingest or a build stops when it holds no config files; the cron answers 503. Nothing is made from defaults.

## 12. Branch rules on `main` (D175, D385, D387)

`main` is protected by a GitHub ruleset, kept as `.github/rulesets/main.json` so it is reviewed like code and can be re-imported. It takes effect only once the owner imports it (step 1); `docs/state.md` says whether that has happened.

1. Settings → Rules → Rulesets → New ruleset → Import a ruleset → choose `.github/rulesets/main.json` → Create. If an older copy is listed, edit that one instead (step 4).
2. What it holds: no deletion, no force push, linear history, a pull request with its review threads resolved and squash as the only merge method, and the required checks `check` and `browser gate`. No approval count (one owner cannot approve their own PR; code review is CodeRabbit, D143, D192), no bypass actor (GitHub rejects the Actions app as one on a personal repository), and the branch must be up to date with `main` at merge (a PR behind `main` is updated and its checks rerun first, about 4 minutes, 15 with the browser suites; `automerge.yml` leaves a behind PR for a hand merge).
3. Settings → General → Pull Requests: allow squash merging only (the `[deploy]` title rule needs it), and automatically delete head branches.
4. To change a rule, edit the existing ruleset in Settings → Rules → Rulesets and Save changes, then open a PR with the same change to the JSON so the file matches. Do not import a second copy: two active rulesets both apply.
5. Rollback: set the ruleset's enforcement to Disabled. A direct push to `main` is refused while it is active, so a deploy goes through a PR whose title ends `[deploy]`.

## 13. Share links (D153)

Share makes a public listen link (`/s/<token>`). What a link does: [specs/sharing.md](specs/sharing.md).

1. Owner setup: nothing. The routes need `DATABASE_URL` on Vercel Production (section 11, step 7), which production has; without it Share sends the page's own address, as before. The tables `share_links` and `share_budget` create themselves on the first Share; there is nothing to seed or migrate.
2. Check: open a briefing whose audio has played once, More actions → Share, open the link in a private window and press Play.

## 14. The audio login for the run state (D381, once)

The audio job writes the cost ledger and the legacy count (`state/costs-*.json`, `state/usage.json`). It has no `DATABASE_URL` on purpose (SEC-03: it runs a third-party voice API), so it gets its own Postgres login that can see those two kinds of row and nothing else. Do this once, before the workflow change merges; the state switch stays off until a later change turns it on (step 4).

1. In the Neon console open the SQL editor for the production database, as the owner role, and run the block below with `<password>` replaced by a long random password (not stored anywhere else). It creates the table if it is not there, the login, and a row policy that limits the login to the audio files. Run it once; a second run stops at "role already exists".

```sql
create table if not exists state_documents (
  path text primary key,
  content text not null,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
create role audio_state login password '<password>';
grant usage on schema public to audio_state;
grant select, insert, update on state_documents to audio_state;
alter table state_documents enable row level security;
create policy audio_state_rows on state_documents to audio_state
  using (path ~ '^state/(costs-[0-9]{4}-[0-9]{2}|usage)\.json$')
  with check (path ~ '^state/(costs-[0-9]{4}-[0-9]{2}|usage)\.json$');
```

2. Make the connection string for that login: the owner's string with the user `audio_state` and the new password in place of the owner's (Neon: Connect, choose the role). Use the same pooled host as `DATABASE_URL`.
3. Put it in `.env` as `AUDIO_DATABASE_URL` and run `pnpm run secrets:push --only github` (or add it by hand: Settings → Secrets and variables → Actions → New repository secret). GitHub only, never Vercel: the site does not use it and the shared `DATABASE_URL` stays out of the audio job.
4. Merge the pull request (it edits `audio.yml`, `run.yml` and `podcast.yml`, which only you can merge). Nothing changes until the repository variable `SINGULARITY_STATE_STORE` is `postgres`, which a later change sets once every job saves its state.
5. Check the login with the secret's own string, since a wrong password or host would stop the audio job: from a terminal, `psql '<the AUDIO_DATABASE_URL string>' -c 'select path from state_documents'`. It connects and lists only `state/costs-...` and `state/usage.json` rows, however many others exist.

To rotate: `alter role audio_state password '<new>'`, then update the secret. To remove: `drop owned by audio_state; drop role audio_state;` and delete the secret.

### 14.1 Turn the run state on (D381, once)

Do this only after section 14 is done and its pull request is merged, and not near the daily run: check the Actions tab first, with nothing running or queued. Order matters. Seed after the switch, not before: rows seeded before it can fall one run behind git if a run commits in between, and the first pull then writes them over the newer files without any error. After the switch, a job with no row simply keeps its files and saves them, so the worst overlap is a red run.

1. Settings → Secrets and variables → Actions → Variables → New repository variable: `SINGULARITY_STATE_STORE` = `postgres`.
2. Actions → seed → Run workflow with `state` on and `dry_run` on. The step "Seed the run state" lists the files it would write.
3. Run it again with `dry_run` off. It writes one row per `state/*.json` on `main` that has none, and never replaces a row.
4. Check it worked: start a `dry_run` daily (Actions → run). The Gate log has a `state store:` line and the Commit step is green. Then in the Neon SQL editor, as the owner role: `select path, version, updated_at from state_documents order by updated_at desc limit 5`. The newest `state/costs-...json` row has the time of that dry run.
5. The site reads the run state from the same table once it has the switch too (`state/last-run.json` for the cron and the status polls, D300 step 5). Vercel → the project → Settings → Environment Variables → add `SINGULARITY_STATE_STORE` = `postgres` for Production, then redeploy. Until it is set the site reads `main`, as before. Set it before the pull request that stops committing `state/` merges: after that `main`'s copy is frozen.

After the cutover (D300 step 5) there is no turning it off: git holds no `state/`, so a job without the switch stops in Actions. To go back to an earlier state, run `singularity state pull` in a checkout, which writes the rows over `state/`.

## 15. Rename the repository to `singularityfm-app` (D382, once)

Do these in order. GitHub redirects the old address for git, the web pages and the API; Vercel, the Claude GitHub App and CodeRabbit follow the repository by its id.

1. GitHub: Settings → General → Repository name → `singularityfm-app` → Rename.
2. In `.env`, set `GITHUB_REPOSITORY=somesh-ks/singularityfm-app`, then run `pnpm run secrets:push`. The site starts Regenerate and Catch up runs with it, so do this right after step 1.
3. Merge the rename pull request (it edits `AGENTS.md`, which only you merge).
4. On each machine: `git remote set-url origin https://github.com/somesh-ks/singularityfm-app.git`.
5. Claude project settings → Repositories: replace the old address with the new one.
6. Check: GitHub → Settings → Developer settings → the site's fine-grained token still lists `singularityfm-app`; one Regenerate from the site starts a run.

Never create a new repository called `knowledge-hub`: it ends the redirect for every old link.

## 16. Domain move

The site's address has one home: `url` in `site.json`. The site (`astro.config.mjs` site, canonical and sitemap; the analytics host), the engine (`health` default, push VAPID subject, User-Agent), `scripts/smokeLive.mjs` and the `smoke`, `health` and `deploy-due` workflows read it. `retired` lists old hosts; `scripts/siteDomain.test.ts` fails while any tracked file outside `docs/history/` and `docs/decisions/` names one. The design-system and admin repos name the host in their `astro.config.mjs` and docs (their AGENTS.md, Domain section).

To move again:

1. Vercel, the reader's project (section 1.4), Domains: add the new host, then set the old one to redirect (308) to it. Keep the redirect while old installs exist.
2. In one PR: set `url` in `site.json`, add the old host to `retired`, and fix what the test names. Then the same change in the design-system and admin repos.
3. Outside git: Simple Analytics site setting, Google OAuth redirect URIs (admin sign-in), Vercel Blob CORS allowed origins if set, the GitHub repo website field, and any `SINGULARITY_*` Actions variable or Vercel env that names the host.
4. Per-origin browser state does not follow a redirect: favorites, queue, position, the service worker, the installed app and push subscriptions start empty on the new host. Reinstall the app and turn notifications on again there.
5. After the next production deploy, the `smoke` and `health` runs go green and close their issues.

## 17. Move the content store to Cloudflare R2 (D406, once)

Merging the code changes nothing: the store stays in Vercel Blob until step 7. If Blob is blocked before step 5, the copy has to wait until Vercel opens it again.

1. Cloudflare → R2 → the bucket `singularityfm-podcast` → Settings → Custom Domains → connect `podcast-files.someshks.com`. This makes the files public, as they are on Blob.
2. Cloudflare → someshks.com → Caching → Cache Rules. For the hostname `podcast-files.someshks.com`: eligible for cache; Edge TTL, use the cache-control header; Status code TTL, 400 to 499, no-store. Without the last one a turn that was asked for too early stays "not found" for 3 minutes.
3. Same zone → Rules → Response header transform rule, same hostname: set `Access-Control-Allow-Origin` to `*` and `Access-Control-Expose-Headers` to `Content-Length, Content-Range, ETag`. Use this rule and not the bucket's CORS setting: that one answers only requests with an `Origin`, so a copy cached by a server's read would reach the player without it. Then Security → Bots: Bot Fight Mode must be off, or it may turn away GitHub's and Vercel's reads.
4. R2 → Manage API tokens → create one with Object Read & Write for this bucket only. Put `R2_ENDPOINT` (the bucket's S3 API address, bucket name included), `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in `.env`, leave `SINGULARITY_BLOB_STORE` empty, and run `pnpm run secrets:push`. Never paste them into chat.
5. Actions → store-copy → Run workflow, step `count`. It changes nothing. Compare its number with the Blob operations left this month (Vercel → Usage). Then step `copy`, with no run, audio, podcast or ingest job going or queued: one that writes meanwhile stops the copy. A copied file counts as new, so the 120 day audio prune starts over.
6. Check the new address: `curl -sI https://podcast-files.someshks.com/content/manifest.json` answers 200; `curl -sI https://podcast-files.someshks.com/audio/none.mp3` answers 404 twice, never with `cf-cache-status: HIT`; both carry `access-control-allow-origin: *`. Note how long an uncached page takes now (`pnpm exec tsx scripts/perfProbe.ts https://play.singularityfm.app`), to compare in step 8.
7. Switch.
    1. Pause: `SINGULARITY_STORE_PAUSED=1` in `.env`, `pnpm run secrets:push`, redeploy the reader in Vercel. What is stored keeps playing; Generate, Catch up, delete and new narration answer "unavailable", and a scheduled job stops at the store before it spends anything.
    2. When the deploy is live, wait a minute for calls still running (20 seconds at most) and until no run, audio, podcast or ingest job from before the pause is left in Actions, running or queued.
    3. Run step `copy` once more.
    4. Set `SINGULARITY_BLOB_STORE=r2` and `SINGULARITY_STORE_PAUSED=0`, run `pnpm run secrets:push`, redeploy. Jobs save to R2 from the push on; the reader writes nothing until its deploy is live, so nothing splits. When it is live, run step `links`. Start again any job that the pause stopped.
8. Check: an old briefing plays and seeks, one downloads, a new Catch up plays, an old share link opens, and `health` is green. Compare the page time with step 6.

To go back: run store-copy with `to` = `blob`, step `count` first: past 2,000 writes in a month Vercel blocks the store, and its number is for one copy. Then step 7 the same way, with `to` = `blob` and `SINGULARITY_BLOB_STORE=blob` (not empty: `secrets:push` skips empty values). Keep the Blob store, its token and its files for a month after the move.
