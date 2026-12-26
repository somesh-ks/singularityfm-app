import { createHash, timingSafeEqual } from "node:crypto";
import {
  DEFAULT_SCHEDULE,
  EMPTY_LAST_RUN,
  LastRunFile,
  ScheduleFile,
  scheduleZone,
  stockholmHour,
  weekday,
  zonedDate,
  zonedHour,
} from "@singularityfm/core";
import { storePaused } from "@singularityfm/core/r2";
import { configStoreUrl, type SqlClient } from "@singularityfm/engine/config-paths";
import { decideRun, GENERATE_AHEAD_HOURS } from "@singularityfm/engine/gate";
import { readServerConfig, type ServerEnv, secretsOf } from "./config";
import {
  createGitHubClient,
  createVariableWriter,
  type FetchLike,
  RUN_SCHEDULE_VARIABLE,
  scheduleCopy,
} from "./github";
import type { ApiResult } from "./http";
import { describeError } from "./redact";
import { readStateFile, StateUnreadable } from "./stateRead";

/**
 * GET /api/cron/run: what starts the scheduled briefing on time (D61). Since late August 2026
 * GitHub has started this repository's scheduled runs hours late (the 07:13 entry ran between 13:11
 * and 14:02), so Vercel Cron calls this route once in every UTC hour (vercel.json; on the Hobby plan
 * a call lands anywhere in its hour). Each call reads the schedule from the config store (D296), or config/schedule.json on main with the store off;
 * with the store on, an hour its copy (RUN_SCHEDULE, D360) shows as unscheduled ends there, so the database sleeps. In the
 * schedule's own hour, in its time zone, which is the daily hour or the weekly slot's hour on its day,
 * it asks the engine's gate, with state/last-run.json, whether anything is due, and only then
 * dispatches run.yml as a scheduled run. The workflow's gate decides again, so a second call in the
 * same hour, or GitHub's own late run, ends gated. A call Vercel never makes is left to that late
 * run.
 */

export type CronBody =
  | { dispatched: true; run_id: number | null; reason: string }
  | { dispatched: false; reason: string }
  | {
      error:
        | "unauthorized"
        | "unavailable"
        | "github_failed"
        | "config_store_unavailable"
        | "state_store_unavailable";
    };

export interface CronDeps {
  env: ServerEnv;
  fetch: FetchLike;
  now: () => Date;
  log?: (message: string) => void;
  /** Opens the config store (D149). Tests pass a fake; left out, the Neon driver is used. */
  connectConfigStore?: (databaseUrl: string) => Promise<SqlClient>;
}

/**
 * How long the cron waits for the config store's answer (not its module load) before it reads
 * main instead: well inside the function's limit.
 */
export const STORE_READ_TIMEOUT_MS = 5000;

/** The config store is on and did not answer; main no longer holds the schedule (D296). */
class StoreUnreadable extends Error {}

/**
 * The schedule's text: from the config store when it is on (D149, D296), the only copy of the
 * owner's schedule; from main when the store is off. A store that is on and does not answer stops
 * the call: the run it would start cannot read the owner's config either.
 */
async function readSchedule(
  deps: CronDeps,
  github: ReturnType<typeof createGitHubClient>,
): Promise<string | null> {
  const storeUrl = configStoreUrl(deps.env);
  if (storeUrl !== null) {
    try {
      // Loaded only with the store on, so the function never loads the driver while it is off.
      // A database that hangs must not spend the call: Vercel makes one an hour. The wait counts
      // from the query, not the module load: the load is local code, and a slow cold start (or a
      // loaded host) that spent the wait made the cron read main's hour in place of the stored one,
      // starting the run at the wrong hour.
      const { readStoredSchedule } = await import("./configStore");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer in time")), STORE_READ_TIMEOUT_MS);
      });
      const stored = await Promise.race([readStoredSchedule(storeUrl, deps), late]).finally(() =>
        clearTimeout(timer),
      );
      // No row, or one that is not JSON or fails the schema: the run this would start stops at its
      // own config check, so nothing is dispatched and the 503 shows in the cron log.
      if (
        stored === null ||
        parseJson(stored, (v) => ScheduleFile.safeParse(v).data ?? null) === null
      ) {
        throw new StoreUnreadable();
      }
      return stored;
    } catch (error) {
      deps.log?.(`config store unreachable: ${describeError(error, [storeUrl])}`);
      throw new StoreUnreadable();
    }
  }
  // Store off: the schedule a run on this checkout gets is the examples' (`config pull`), so the
  // cron reads the same, unless the checkout commits a schedule of its own.
  return (
    (await github.readFile("config/schedule.json", "main")) ??
    (await github.readFile("config/examples/schedule.json", "main"))
  );
}

/**
 * The UTC hour the cron reads the store whatever its copy says, and confirms the copy: a schedule
 * written to the store by something other than the site's save (`config push`, a seed) reaches the
 * copy within a day.
 */
export const COPY_REFRESH_UTC_HOUR = 3;

/**
 * A copy not confirmed against the store for this long is not used: with the token unable to write
 * the variable, the copy would keep an old schedule and skip a new hour for good. The daily read
 * confirms it every 24 hours, so this leaves a missed or late call a day of room.
 */
export const COPY_MAX_AGE_MS = 36 * 3_600_000;

/**
 * The schedule from its copy in a repository variable (D360), or null when there is none, it does
 * not parse, or it is too old. The cron used to open the store every hour to learn that nothing was
 * scheduled; the database (Neon's free plan, 100 compute hours a month) then stayed awake 5 minutes
 * for each call, at least 2 hours a day. The copy only decides that an hour is not the schedule's:
 * in the schedule's hours the store is read as before.
 */
async function readScheduleCopy(
  deps: CronDeps,
  github: ReturnType<typeof createGitHubClient>,
  now: Date,
  secrets: ReadonlyArray<string | undefined>,
): Promise<{ text: string; schedule: ScheduleFile } | null> {
  try {
    const copy = parseJson(await github.readVariable(RUN_SCHEDULE_VARIABLE), (value) => {
      const { checked_at, schedule } = (value ?? {}) as {
        checked_at?: unknown;
        schedule?: unknown;
      };
      const age = now.getTime() - Date.parse(String(checked_at));
      // A minute of room for another instance's clock running ahead of this one's.
      return typeof schedule === "string" && age >= -60_000 && age <= COPY_MAX_AGE_MS
        ? schedule
        : null;
    });
    const schedule = parseJson(copy, (value) => ScheduleFile.safeParse(value).data ?? null);
    return copy !== null && schedule !== null ? { text: copy, schedule } : null;
  } catch (error) {
    deps.log?.(`schedule copy unread: ${describeError(error, secrets)}`);
    return null;
  }
}

/** Vercel asks for at least 16 characters; anything shorter is treated as not configured. */
export const MIN_CRON_SECRET_CHARS = 16;

const HOUR_MS = 3_600_000;

/**
 * True in the scheduled hour and the GENERATE_AHEAD_HOURS before it: a run starts ahead, generates, and publishes
 * at the scheduled time (D193; the engine's gate holds the commit). Hour 0 has no hour before it
 * on the same date, so it starts in its own hour.
 */
function inScheduleHour(at: Date, zone: string, hour: number): boolean {
  const local = zonedHour(at, zone);
  return local <= hour && local >= Math.max(0, hour - GENERATE_AHEAD_HOURS);
}

/**
 * Which of the schedule's hours this is, on the schedule's clock: the daily one first, then the
 * weekly one. Vercel calls once in each UTC hour, anywhere in it, so the call counts when its UTC
 * hour overlaps the schedule's hour. In a whole-hour zone that is the hour itself; in a half-hour
 * zone (India) both UTC hours that overlap it count, so no call can miss it, and the gate keeps the
 * second from running again.
 */
export function slotAt(schedule: ScheduleFile, now: Date): "daily" | "weekly" | null {
  const zone = scheduleZone(schedule.timezone);
  const start = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  // An end of the UTC hour on another local date than the call's is not this call's hour: the run
  // is decided for the call's own date.
  const today = zonedDate(now, zone);
  const ends = [new Date(start), new Date(start + HOUR_MS - 1)].filter(
    (at) => zonedDate(at, zone) === today,
  );
  if (schedule.enabled && ends.some((at) => inScheduleHour(at, zone, schedule.hour)))
    return "daily";
  const { weekly } = schedule;
  const inWeekly = (at: Date) =>
    weekday(zonedDate(at, zone)) === weekly.day && inScheduleHour(at, zone, weekly.hour);
  return weekly.enabled && ends.some(inWeekly) ? "weekly" : null;
}

/** The minute of the hour run.yml's fallback entries fire at (`13 <hour> * * *`). */
const FALLBACK_MINUTE = 13;

/**
 * The Stockholm hour for RUN_CRON, run.yml's fallback: the hour whose 13th minute, Stockholm time,
 * falls inside `hour` in `zone` today (New York 07:00 is 13:00 in Stockholm for most of the year,
 * 12:00 in the weeks the two clock changes do not coincide). The workflow's schedule entries are
 * in Stockholm time, so this is exact only until either zone changes its clock; the cron route
 * above reads the zone itself and is exact all year.
 */
export function fallbackCronHour(hour: number, zone: string, now: Date): number {
  const date = zonedDate(now, zone);
  // Every listed zone is a whole or half hour from UTC, so stepping UTC hours at minute 13 visits
  // each local hour once; start well before the local midnight and stop two days on.
  const start = Date.parse(`${date}T00:${FALLBACK_MINUTE}:00Z`) - 15 * HOUR_MS;
  for (let step = 0; step < 72; step += 1) {
    const at = new Date(start + step * HOUR_MS);
    if (zonedDate(at, zone) >= date && zonedHour(at, zone) === hour) return stockholmHour(at);
  }
  return hour;
}

/** Compares digests, so the time taken says nothing about the secret, even its length. */
function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** The file's JSON checked against its schema, or null when there is no file or it does not parse. */
function parseJson<T>(text: string | null, parse: (value: unknown) => T | null): T | null {
  if (text === null) return null;
  try {
    return parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export async function handleCron(
  authorization: string | null,
  deps: CronDeps,
): Promise<ApiResult<CronBody>> {
  const secret = deps.env.CRON_SECRET?.trim();
  const config = readServerConfig(deps.env);
  if (!secret || secret.length < MIN_CRON_SECRET_CHARS || !config) {
    deps.log?.("not configured: CRON_SECRET or the GitHub settings are missing");
    return { status: 503, body: { error: "unavailable" } };
  }
  if (!authorization || !sameSecret(authorization, `Bearer ${secret}`)) {
    return { status: 401, body: { error: "unauthorized" } };
  }

  // The run would stop at the paused store. The next hour's call starts it instead.
  if (storePaused(deps.env)) {
    deps.log?.("the content store is paused for a move (runbook 17)");
    return { status: 503, body: { error: "unavailable" } };
  }

  const now = deps.now();
  const github = createGitHubClient(config, deps.fetch);
  try {
    const storeOn = configStoreUrl(deps.env) !== null;
    const secrets = [...secretsOf(config), secret];
    const copy = storeOn ? await readScheduleCopy(deps, github, now, secrets) : null;
    const confirm = now.getUTCHours() === COPY_REFRESH_UTC_HOUR;
    if (copy && slotAt(copy.schedule, now) === null && !confirm) {
      return { status: 200, body: { dispatched: false, reason: "not the schedule's hour" } };
    }
    const scheduleText = await readSchedule(deps, github);
    if (storeOn && scheduleText !== null && (confirm || scheduleText !== copy?.text)) {
      // The store is the owner's schedule; the copy follows it, and a failed write only costs the
      // database reads the copy would have saved, once the copy is too old to use.
      await createVariableWriter(config, deps.fetch)(
        RUN_SCHEDULE_VARIABLE,
        scheduleCopy(scheduleText, now),
      ).catch((error: unknown) =>
        deps.log?.(`schedule copy not written: ${describeError(error, secretsOf(config))}`),
      );
    }
    const schedule =
      scheduleText === null
        ? DEFAULT_SCHEDULE
        : parseJson(scheduleText, (value) => ScheduleFile.safeParse(value).data ?? null);
    if (!schedule) {
      // The run would stop on the same file, so there is nothing to start.
      deps.log?.("config/schedule.json does not parse; nothing dispatched");
      return { status: 200, body: { dispatched: false, reason: "the schedule does not parse" } };
    }
    const slot = slotAt(schedule, now);
    if (!slot) {
      return { status: 200, body: { dispatched: false, reason: "not the schedule's hour" } };
    }

    // A record that does not parse counts as none: the workflow's own gate reads the same file
    // and stops with the reason.
    const lastRun =
      parseJson(
        await readStateFile("state/last-run.json", github, deps.env),
        (value) => LastRunFile.safeParse(value).data ?? null,
      ) ?? EMPTY_LAST_RUN;
    const decision = decideRun({
      now,
      mode: "scheduled",
      lastRun,
      force: false,
      cadenceDays: schedule.cadence_days,
      weekly: schedule.weekly,
      zone: scheduleZone(schedule.timezone),
      dailyEnabled: schedule.enabled,
    });
    // The weekly slot's own hour starts only the weekly pass. Its day has no briefing at all (the
    // gate gives the day to the weekly podcast), so the daily hour that day starts nothing.
    if (slot === "weekly" && !decision.runWeekly) {
      return { status: 200, body: { dispatched: false, reason: "the weekly pass has run today" } };
    }
    if (!decision.due && !decision.runWeekly) {
      return { status: 200, body: { dispatched: false, reason: decision.reason } };
    }

    // Named for what it makes (D217): the run list and health tell the kinds apart by it.
    const label = `${decision.runWeekly ? (decision.due ? "daily and weekly" : "weekly") : "daily"} ${decision.date}`;
    const runId = await github.dispatch({ mode: "scheduled", label });
    deps.log?.(`dispatched run.yml at the ${slot} hour: ${decision.reason}`);
    return { status: 200, body: { dispatched: true, run_id: runId, reason: decision.reason } };
  } catch (error) {
    if (error instanceof StoreUnreadable) {
      return { status: 503, body: { error: "config_store_unavailable" } };
    }
    if (error instanceof StateUnreadable) {
      deps.log?.("the run state store did not answer; nothing dispatched");
      return { status: 503, body: { error: "state_store_unavailable" } };
    }
    deps.log?.(`GitHub failed: ${describeError(error, [...secretsOf(config), secret])}`);
    return { status: 502, body: { error: "github_failed" } };
  }
}
