/**
 * Admin analytics:
 *   GET /api/admin/analytics?days=7|30|90&bots=0|1[&fresh=1]      per UTC day
 *   GET /api/admin/analytics?minutes=60|1440&bots=0|1[&fresh=1]   per minute
 *
 * Everything is computed from tables that already exist; there is no event
 * log of its own. Buckets are `ms / bucketMs`: UTC days for `days`, minutes for
 * `minutes`. The range is the last `days` (or `minutes`) buckets including the
 * current one. The `*PerDay` series and `range.dayStarts` hold one entry per
 * bucket whichever the unit is (`range.unit`).
 *
 * Minute views: "WAU" becomes users active in the trailing 15 minutes, and
 * retention (a days-after-signup measure) is not computed (cohorts of 0).
 *
 * Fast path: every query runs in ONE `db.batch([...])` round trip, each one an
 * indexed timestamp range grouped by day in SQL (indexes: migration
 * 0019_analytics_indexes.sql). The finished JSON is kept in the Workers cache
 * for 5 minutes per (days, bots), 30 seconds per (minutes, bots); `fresh=1`
 * recomputes and overwrites it. The
 * response says which with `X-Analytics-Cache: hit|miss`.
 *
 * Humans only by default: every per-user metric filters on users.role !=
 * 'bot'. `bots=1` drops that filter. Admin accounts count as humans.
 *
 * What is deliberately NOT here (no honest source in D1):
 * - page views / visitors: Cloudflare Web Analytics (client beacon) owns that;
 * - guest activity: guests never upload stat_attempts or chat;
 * - mutes issued over time: users.chat_muted_until is current state only, so
 *   only "muted right now" and report resolutions of kind 'muted' are shown;
 * - live rooms by human/bot: live_rooms has no owner column, so the rooms
 *   series ignores the bots toggle (and includes match rooms);
 * - session length / time on site: no session activity is recorded.
 */

import { requireUser, type AuthStore, type RequestContext } from './auth';
import { TOS_VERSION } from './terms';
import { CHAT_SURFACES, type AnalyticsReport, type ChatSurface, type Retention } from './analyticsTypes';

export { CHAT_SURFACES, type AnalyticsReport, type ChatSurface, type Retention };

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;
export const ANALYTICS_RANGES = [7, 30, 90] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
export const ANALYTICS_MINUTE_RANGES = [60, 1440] as const;
export type AnalyticsMinuteRange = (typeof ANALYTICS_MINUTE_RANGES)[number];

/** A report window: `count` buckets of one day or one minute. */
export type AnalyticsWindow =
  | { unit: 'day'; count: AnalyticsRange }
  | { unit: 'minute'; count: AnalyticsMinuteRange };

/** Bucket length in ms, and how many buckets the trailing "active" series spans. */
export function windowShape(unit: AnalyticsWindow['unit']): { bucketMs: number; trailing: number } {
  return unit === 'day' ? { bucketMs: DAY_MS, trailing: 7 } : { bucketMs: MINUTE_MS, trailing: 15 };
}

/** How long a computed report is served from the Workers cache. */
export const ANALYTICS_CACHE_SECONDS = 300;
export const ANALYTICS_MINUTE_CACHE_SECONDS = 30;

export const OMITTED_METRICS: string[] = [
  'Page views and visitors: see Cloudflare Web Analytics.',
  'Guest activity: guests do not upload stats or chat, so DAU/WAU count signed-in accounts only.',
  'Mutes over time: only current mutes are stored; muted-by-report resolutions are counted instead.',
  'Rooms per day ignore the bots toggle: live rooms have no owner (match rooms included).',
  'Session length: no per-session activity is recorded.',
];

type Row = Record<string, unknown>;
interface Q {
  sql: string;
  params: unknown[];
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** SQL fragment restricting `col` (a user id) to humans, or '1=1' with bots. */
function who(col: string, bots: boolean): string {
  return bots ? '1=1' : `${col} IN (SELECT id FROM users WHERE role != 'bot')`;
}

/**
 * Every query the report needs, keyed by name. Each filters on an indexed
 * timestamp range and groups by day in SQL; the bot filter is a
 * non-correlated `IN (SELECT id ...)`, evaluated once per statement.
 */
export function buildAnalyticsQueries(o: {
  from: number;
  to: number;
  actFrom: number;
  now: number;
  bots: boolean;
  /** Bucket length (ms); a day unless given. */
  bucketMs?: number;
}) {
  const { from, to, actFrom, now, bots } = o;
  const D = `${Math.floor(o.bucketMs ?? DAY_MS)}`;
  const userFilter = bots ? '1=1' : "role != 'bot'";
  const botIds = "(SELECT id FROM users WHERE role = 'bot')";
  const botKeys = "(SELECT 'u:' || id FROM users WHERE role = 'bot')";
  const q = (sql: string, ...params: unknown[]): Q => ({ sql, params });
  return {
    total: q(`SELECT COUNT(*) AS n FROM users WHERE ${userFilter}`),
    signups: q(
      `SELECT id, created_at / ${D} AS d FROM users WHERE created_at >= ? AND created_at < ? AND ${userFilter}`,
      from,
      to,
    ),
    // Activity = a practice attempt, a chat message, a Quick Play match or a
    // tournament attempt. From before the range (6 days, or 14 minutes) so the
    // trailing series has its full window on the first bucket.
    activity: q(
      `SELECT DISTINCT u, d FROM (
          SELECT user_id AS u, at / ${D} AS d FROM stat_attempts WHERE at >= ?1 AND at < ?2
          UNION SELECT user_id, created_at / ${D} FROM chat_messages WHERE created_at >= ?1 AND created_at < ?2
          UNION SELECT entrant_a_user_id, created_at / ${D} FROM quickplay_matches WHERE created_at >= ?1 AND created_at < ?2
          UNION SELECT entrant_b_user_id, created_at / ${D} FROM quickplay_matches
            WHERE created_at >= ?1 AND created_at < ?2 AND entrant_b_user_id IS NOT NULL
          UNION SELECT user_id, created_at / ${D} FROM tournament_attempts WHERE created_at >= ?1 AND created_at < ?2
        ) WHERE ${who('u', bots)}`,
      actFrom,
      to,
    ),
    terms: q(
      `SELECT
          SUM(CASE WHEN tos_version = ?1 THEN 1 ELSE 0 END) AS current,
          SUM(CASE WHEN tos_version IS NOT NULL AND tos_version != ?1 THEN 1 ELSE 0 END) AS outdated,
          SUM(CASE WHEN tos_version IS NULL THEN 1 ELSE 0 END) AS never,
          SUM(CASE WHEN tos_accepted_at >= ?2 AND tos_accepted_at < ?3 THEN 1 ELSE 0 END) AS accepted
         FROM users WHERE ${userFilter}`,
      TOS_VERSION,
      from,
      to,
    ),
    teams: q(
      `SELECT status, COUNT(*) AS n FROM teams
        WHERE created_at >= ? AND created_at < ? AND requested_by IS NOT NULL AND ${who('requested_by', bots)}
        GROUP BY status`,
      from,
      to,
    ),
    teamsPending: q(`SELECT COUNT(*) AS n FROM teams WHERE status = 'pending' AND ${who('requested_by', bots)}`),
    tossupsPerDay: q(
      `SELECT at / ${D} AS d, COUNT(*) AS n FROM stat_attempts
        WHERE at >= ? AND at < ? AND is_tossup = 1 AND ${who('user_id', bots)} GROUP BY d`,
      from,
      to,
    ),
    tossupTotals: q(
      `SELECT COUNT(*) AS heard, SUM(correct) AS correct, SUM(powered) AS powers, SUM(neg) AS negs,
              AVG(CASE WHEN correct = 1 THEN buzz_permille END) AS depth,
              SUM(CASE WHEN correct = 1 AND buzz_permille IS NOT NULL THEN 1 ELSE 0 END) AS depth_n
         FROM stat_attempts WHERE at >= ? AND at < ? AND is_tossup = 1 AND ${who('user_id', bots)}`,
      from,
      to,
    ),
    categories: q(
      `SELECT category, COUNT(*) AS heard, SUM(correct) AS correct FROM stat_attempts
        WHERE at >= ? AND at < ? AND ${who('user_id', bots)}
        GROUP BY category ORDER BY heard DESC, category LIMIT 10`,
      from,
      to,
    ),
    // A match counts as human when at least one entrant is human.
    quickPlay: q(
      `SELECT created_at / ${D} AS d, COUNT(*) AS n FROM quickplay_matches
        WHERE created_at >= ? AND created_at < ?
          ${bots ? '' : `AND NOT (entrant_a_user_id IN ${botIds} AND (entrant_b_user_id IS NULL OR entrant_b_user_id IN ${botIds}))`}
        GROUP BY d`,
      from,
      to,
    ),
    rooms: q(
      `SELECT created_at / ${D} AS d, COUNT(*) AS n FROM live_rooms WHERE created_at >= ? AND created_at < ? GROUP BY d`,
      from,
      to,
    ),
    tournamentMatches: q(
      `SELECT finished_at / ${D} AS d, COUNT(*) AS n FROM bracket_matches
        WHERE finished_at >= ? AND finished_at < ?
          ${bots ? '' : `AND NOT (entrant_a_key IN ${botKeys} AND (entrant_b_key IS NULL OR entrant_b_key IN ${botKeys}))`}
        GROUP BY d`,
      from,
      to,
    ),
    messages: q(
      `SELECT created_at / ${D} AS d,
              CASE WHEN channel = 'lobby' THEN 'lobby'
                   WHEN channel LIKE 'room:%' THEN 'room'
                   WHEN channel LIKE 'dm:%' THEN 'dm'
                   WHEN channel LIKE 'group:%' THEN 'group'
                   WHEN channel LIKE 'team:%' THEN 'team'
                   ELSE 'other' END AS s,
              COUNT(*) AS n
         FROM chat_messages WHERE created_at >= ? AND created_at < ? AND ${who('user_id', bots)}
        GROUP BY d, s`,
      from,
      to,
    ),
    reportsOpened: q(
      `SELECT created_at / ${D} AS d, COUNT(*) AS n FROM chat_reports
        WHERE created_at >= ? AND created_at < ? AND ${who('reporter_id', bots)} GROUP BY d`,
      from,
      to,
    ),
    reportsResolved: q(
      `SELECT resolved_at / ${D} AS d, resolution, COUNT(*) AS n FROM chat_reports
        WHERE resolved_at >= ? AND resolved_at < ? AND ${who('reporter_id', bots)}
        GROUP BY d, resolution`,
      from,
      to,
    ),
    openReports: q(`SELECT COUNT(*) AS n FROM chat_reports WHERE resolved_at IS NULL AND ${who('reporter_id', bots)}`),
    mutedNow: q(`SELECT COUNT(*) AS n FROM users WHERE chat_muted_until > ? AND ${userFilter}`, now),
  };
}

export async function computeAnalytics(
  db: D1Database,
  opts: { days: AnalyticsRange; bots: boolean; now: number } | { window: AnalyticsWindow; bots: boolean; now: number },
): Promise<AnalyticsReport> {
  const { bots, now } = opts;
  const win: AnalyticsWindow = 'window' in opts ? opts.window : { unit: 'day', count: opts.days };
  const { bucketMs, trailing } = windowShape(win.unit);
  // `days` / `today` / `firstDay` below name buckets of either unit.
  const days = win.count;
  const today = Math.floor(now / bucketMs);
  const firstDay = today - days + 1;
  const from = firstDay * bucketMs;
  const to = (today + 1) * bucketMs; // exclusive
  const dayStarts = Array.from({ length: days }, (_, i) => (firstDay + i) * bucketMs);
  const fill = (rs: Row[]): number[] => {
    const out = new Array<number>(days).fill(0);
    for (const r of rs) {
      const i = num(r.d) - firstDay;
      if (i >= 0 && i < days) out[i] = (out[i] ?? 0) + num(r.n);
    }
    return out;
  };

  // One round trip: every statement in a single D1 batch.
  const queries = buildAnalyticsQueries({ from, to, actFrom: from - (trailing - 1) * bucketMs, now, bots, bucketMs });
  const keys = Object.keys(queries) as Array<keyof typeof queries>;
  const results = await db.batch<Row>(keys.map((k) => db.prepare(queries[k].sql).bind(...queries[k].params)));
  const R = Object.fromEntries(keys.map((k, i) => [k, results[i]?.results ?? []])) as Record<
    keyof typeof queries,
    Row[]
  >;
  const first = (k: keyof typeof queries): Row => R[k][0] ?? {};

  // ---- Users & growth ------------------------------------------------------
  const signupRows = R.signups;
  const byDay = new Map<number, Set<number>>();
  const activePairs = new Set<string>();
  for (const r of R.activity) {
    const d = num(r.d);
    const u = num(r.u);
    activePairs.add(`${u}:${d}`);
    let s = byDay.get(d);
    if (!s) byDay.set(d, (s = new Set()));
    s.add(u);
  }
  const dau = dayStarts.map((_, i) => byDay.get(firstDay + i)?.size ?? 0);
  const wau = dayStarts.map((_, i) => {
    const s = new Set<number>();
    for (let k = 0; k < trailing; k++) for (const u of byDay.get(firstDay + i - k) ?? []) s.add(u);
    return s.size;
  });
  const inRange = new Set<number>();
  for (let d = firstDay; d <= today; d++) for (const u of byDay.get(d) ?? []) inRange.add(u);

  const retention = (n: number): Retention => {
    // Days after signup: not meaningful on minute buckets.
    if (win.unit !== 'day') return { cohort: 0, retained: 0 };
    let cohort = 0;
    let retained = 0;
    for (const r of signupRows) {
      const d = num(r.d);
      if (d + n > today) continue;
      cohort += 1;
      if (activePairs.has(`${num(r.id)}:${d + n}`)) retained += 1;
    }
    return { cohort, retained };
  };

  const termsRow = first('terms');
  const teamCount = (s: string) => num(R.teams.find((r) => r.status === s)?.n);
  const tossupTotals = first('tossupTotals');
  const resolutionCount = (k: string) =>
    R.reportsResolved.filter((r) => r.resolution === k).reduce((a, r) => a + num(r.n), 0);
  const messagesPerDay = Object.fromEntries(
    CHAT_SURFACES.map((s) => [s, fill(R.messages.filter((r) => r.s === s))]),
  ) as Record<ChatSurface, number[]>;

  return {
    generatedAt: now,
    range: { days: win.unit === 'day' ? days : 0, unit: win.unit, bucketMs, trailing, bots, from, to, dayStarts },
    users: {
      total: num(first('total').n),
      newInRange: signupRows.length,
      signupsPerDay: fill(signupRows.map((r) => ({ d: r.d, n: 1 }))),
      dau,
      wau,
      activeInRange: inRange.size,
      retention: { d1: retention(1), d7: retention(7) },
      terms: {
        currentVersion: TOS_VERSION,
        current: num(termsRow.current),
        outdated: num(termsRow.outdated),
        never: num(termsRow.never),
        acceptedInRange: num(termsRow.accepted),
      },
      teamRequests: {
        inRange: R.teams.reduce((a, r) => a + num(r.n), 0),
        approved: teamCount('approved'),
        rejected: teamCount('rejected'),
        pending: teamCount('pending'),
        pendingNow: num(first('teamsPending').n),
      },
    },
    play: {
      tossupsPerDay: fill(R.tossupsPerDay),
      quickPlayPerDay: fill(R.quickPlay),
      roomsPerDay: fill(R.rooms),
      tournamentMatchesPerDay: fill(R.tournamentMatches),
      topCategories: R.categories.map((r) => ({
        category: String(r.category),
        heard: num(r.heard),
        correct: num(r.correct),
      })),
      tossups: {
        heard: num(tossupTotals.heard),
        correct: num(tossupTotals.correct),
        powers: num(tossupTotals.powers),
        negs: num(tossupTotals.negs),
      },
      buzzDepth: {
        avgPermille: tossupTotals.depth == null ? null : Math.round(num(tossupTotals.depth)),
        n: num(tossupTotals.depth_n),
      },
    },
    chat: {
      messagesPerDay,
      reportsOpenedPerDay: fill(R.reportsOpened),
      reportsResolvedPerDay: fill(R.reportsResolved),
      resolutions: {
        dismissed: resolutionCount('dismissed'),
        deleted: resolutionCount('deleted'),
        muted: resolutionCount('muted'),
      },
      openReportsNow: num(first('openReports').n),
      mutedNow: num(first('mutedNow').n),
    },
    omitted: OMITTED_METRICS,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function reportResponse(body: string, state: 'hit' | 'miss'): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-analytics-cache': state },
  });
}

/** Synthetic cache key per (days, bots) or (minutes, bots); not a real, fetchable URL. */
export function analyticsCacheKey(count: number, bots: boolean, unit: AnalyticsWindow['unit'] = 'day'): Request {
  const range = unit === 'day' ? `days=${count}` : `minutes=${count}`;
  return new Request(`https://analytics.cache.internal/v1?${range}&bots=${bots ? 1 : 0}`);
}

/**
 * Returns null for any path other than /api/admin/analytics.
 *
 * The admin check runs before the cache lookup, so a cached report is only
 * ever served to an admin. `fresh=1` skips the lookup and overwrites the
 * cached copy. `cache` is caches.default in the Worker, null when absent.
 */
export async function handleAdminAnalytics(
  request: Request,
  authStore: AuthStore,
  db: D1Database,
  ctx: RequestContext,
  cache: Cache | null = null,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== '/api/admin/analytics') return null;

  const me = await requireUser(request, authStore, ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);
  if (me.role !== 'admin') return json({ error: 'admin only' }, 403);
  if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);

  let win: AnalyticsWindow;
  const minutesRaw = url.searchParams.get('minutes');
  if (minutesRaw !== null) {
    if (url.searchParams.has('days')) return json({ error: 'pass days or minutes, not both' }, 400);
    const minutes = Number(minutesRaw);
    if (!(ANALYTICS_MINUTE_RANGES as readonly number[]).includes(minutes)) {
      return json({ error: 'minutes must be 60 or 1440' }, 400);
    }
    win = { unit: 'minute', count: minutes as AnalyticsMinuteRange };
  } else {
    const days = Number(url.searchParams.get('days') ?? '7');
    if (!(ANALYTICS_RANGES as readonly number[]).includes(days)) {
      return json({ error: 'days must be 7, 30 or 90' }, 400);
    }
    win = { unit: 'day', count: days as AnalyticsRange };
  }
  const botsRaw = url.searchParams.get('bots') ?? '0';
  if (botsRaw !== '0' && botsRaw !== '1') return json({ error: 'bots must be 0 or 1' }, 400);
  const bots = botsRaw === '1';
  const key = analyticsCacheKey(win.count, bots, win.unit);
  const ttl = win.unit === 'day' ? ANALYTICS_CACHE_SECONDS : ANALYTICS_MINUTE_CACHE_SECONDS;

  if (cache && url.searchParams.get('fresh') !== '1') {
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) return reportResponse(await hit.text(), 'hit');
  }

  const body = JSON.stringify(await computeAnalytics(db, { window: win, bots, now: ctx.now }));
  if (cache) {
    await cache
      .put(
        key,
        new Response(body, {
          headers: {
            'content-type': 'application/json',
            'cache-control': `public, max-age=${ttl}`,
          },
        }),
      )
      .catch(() => undefined);
  }
  return reportResponse(body, 'miss');
}
