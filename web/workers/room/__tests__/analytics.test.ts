/**
 * /api/admin/analytics against real SQL (node:sqlite D1 shim, all migrations).
 */

import { describe, expect, it } from 'vitest';
import { d1Store } from '../auth';
import { DAY_MS, MINUTE_MS, handleAdminAnalytics, type AnalyticsReport } from '../analytics';
import { addUser, makeTestDb, req, someBot, T0, type TestDb } from './chatTestDb';

const NOW = T0; // a UTC-midnight-agnostic fixed clock
const TODAY = Math.floor(NOW / DAY_MS) * DAY_MS;

async function get(t: TestDb, path: string, cookie: string | null) {
  const res = await handleAdminAnalytics(req(path, cookie), d1Store(t.db), t.db, {
    ip: '127.0.0.1',
    colo: 'local',
    now: NOW,
  });
  if (!res) throw new Error(`unhandled ${path}`);
  return { status: res.status, body: (await res.json()) as AnalyticsReport & { error?: string } };
}

function attempt(t: TestDb, userId: number, at: number, o: { correct?: number; neg?: number; cat?: string; buzz?: number } = {}) {
  t.raw
    .prepare(
      `INSERT INTO stat_attempts (user_id, client_id, at, mode, category, correct, neg, powered, is_tossup, buzz_permille, points, created_at)
       VALUES (?, ?, ?, 'tossup', ?, ?, ?, 0, 1, ?, 0, ?)`,
    )
    .run(userId, `c${Math.random()}`, at, o.cat ?? 'Science', o.correct ?? 0, o.neg ?? 0, o.buzz ?? null, at);
}

function message(t: TestDb, userId: number, channel: string, at: number) {
  t.raw
    .prepare('INSERT INTO chat_messages (channel, user_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(channel, userId, 'hi', at);
}

function setup() {
  const t = makeTestDb();
  const admin = addUser(t, 'boss', { role: 'admin', createdAt: TODAY - 200 * DAY_MS });
  const alice = addUser(t, 'alice', { createdAt: TODAY - 10 * DAY_MS });
  const bob = addUser(t, 'bob', { createdAt: TODAY - 40 * DAY_MS, tosVersion: null });
  const bot = someBot(t);
  // Pin every seeded bot outside every range so signups are deterministic.
  t.raw.prepare("UPDATE users SET created_at = ? WHERE role = 'bot'").run(TODAY - 365 * DAY_MS);
  return { t, admin, alice, bob, bot };
}

describe('gating', () => {
  it('401 signed out, 403 non-admin, 400 bad params, null elsewhere', async () => {
    const { t, admin, alice } = setup();
    expect((await get(t, '/api/admin/analytics', null)).status).toBe(401);
    expect((await get(t, '/api/admin/analytics', alice.cookie)).status).toBe(403);
    expect((await get(t, '/api/admin/analytics?days=14', admin.cookie)).status).toBe(400);
    expect((await get(t, '/api/admin/analytics?bots=yes', admin.cookie)).status).toBe(400);
    expect((await get(t, '/api/admin/analytics?days=30', admin.cookie)).status).toBe(200);
    expect(
      await handleAdminAnalytics(req('/api/admin/users', admin.cookie), d1Store(t.db), t.db, {
        ip: '',
        colo: '',
        now: NOW,
      }),
    ).toBeNull();
  });
});

describe('performance shape', () => {
  it('issues every query in a single batch and nothing outside it', async () => {
    const { t, admin } = setup();
    const calls = { batch: 0, direct: 0, statements: 0 };
    const real = t.db;
    // Statements expose only bind(); a direct first/all/run is counted and
    // must stay at zero. Bound statements are unwrapped again inside batch.
    const direct = () => {
      calls.direct++;
      throw new Error('direct statement execution');
    };
    const spyDb = {
      prepare: (sql: string) => ({
        first: direct,
        all: direct,
        run: direct,
        bind: (...a: unknown[]) => ({ inner: real.prepare(sql).bind(...a), first: direct, all: direct, run: direct }),
      }),
      batch: async (stmts: Array<{ inner: D1PreparedStatement }>) => {
        calls.batch++;
        calls.statements += stmts.length;
        return real.batch(stmts.map((s) => s.inner));
      },
    } as unknown as D1Database;
    // Auth reads go through the real db; only the report uses spyDb.
    const res = await handleAdminAnalytics(req('/api/admin/analytics?days=30', admin.cookie), d1Store(t.db), spyDb, {
      ip: '',
      colo: '',
      now: NOW,
    });
    expect(res!.status).toBe(200);
    expect(calls.batch).toBe(1);
    expect(calls.statements).toBeGreaterThan(10);
    expect(calls.direct).toBe(0);
  });

  it('serves (days, bots) from the cache, and fresh=1 bypasses it', async () => {
    const { t, admin, alice } = setup();
    const store = new Map<string, string>();
    const cache = {
      async match(k: Request) {
        const v = store.get(k.url);
        return v === undefined ? undefined : new Response(v);
      },
      async put(k: Request, r: Response) {
        store.set(k.url, await r.text());
      },
    } as unknown as Cache;
    const call = (path: string, cookie: string) =>
      handleAdminAnalytics(req(path, cookie), d1Store(t.db), t.db, { ip: '', colo: '', now: NOW }, cache);

    const a = await call('/api/admin/analytics?days=7', admin.cookie);
    expect(a!.headers.get('x-analytics-cache')).toBe('miss');
    attempt(t, alice.id, TODAY + 1);
    const b = await call('/api/admin/analytics?days=7', admin.cookie);
    expect(b!.headers.get('x-analytics-cache')).toBe('hit');
    expect(((await b!.json()) as AnalyticsReport).play.tossups.heard).toBe(0);
    const c = await call('/api/admin/analytics?days=7&fresh=1', admin.cookie);
    expect(c!.headers.get('x-analytics-cache')).toBe('miss');
    expect(((await c!.json()) as AnalyticsReport).play.tossups.heard).toBe(1);
    // Different key per (days, bots).
    expect((await call('/api/admin/analytics?days=7&bots=1', admin.cookie))!.headers.get('x-analytics-cache')).toBe('miss');
    // Non-admins never reach the cache.
    expect((await call('/api/admin/analytics?days=7', alice.cookie))!.status).toBe(403);
    expect(store.size).toBe(2);
  });
});

describe('ranges', () => {
  it('buckets by UTC day and drops data outside the range', async () => {
    const { t, admin, alice, bob } = setup();
    attempt(t, alice.id, TODAY + 1000, { correct: 1, buzz: 400 });
    attempt(t, alice.id, TODAY - 2 * DAY_MS, { neg: 1 });
    attempt(t, bob.id, TODAY - 20 * DAY_MS, { correct: 1, buzz: 600, cat: 'History' });

    const w = (await get(t, '/api/admin/analytics?days=7', admin.cookie)).body;
    expect(w.range.dayStarts).toHaveLength(7);
    expect(w.range.dayStarts[6]).toBe(TODAY);
    expect(w.play.tossupsPerDay[6]).toBe(1);
    expect(w.play.tossupsPerDay[4]).toBe(1);
    expect(w.play.tossups).toEqual({ heard: 2, correct: 1, powers: 0, negs: 1 });
    expect(w.play.buzzDepth).toEqual({ avgPermille: 400, n: 1 });
    expect(w.users.newInRange).toBe(0);
    expect(w.users.dau[6]).toBe(1);
    expect(w.users.wau[6]).toBe(1);

    const m = (await get(t, '/api/admin/analytics?days=30', admin.cookie)).body;
    expect(m.range.dayStarts).toHaveLength(30);
    expect(m.play.tossups.heard).toBe(3);
    expect(m.play.topCategories[0]).toEqual({ category: 'Science', heard: 2, correct: 1 });
    expect(m.users.newInRange).toBe(1); // alice
    expect(m.users.signupsPerDay[29 - 10]).toBe(1);
    expect(m.users.activeInRange).toBe(2);

    const q = (await get(t, '/api/admin/analytics?days=90', admin.cookie)).body;
    expect(q.users.newInRange).toBe(2); // alice + bob
    expect(q.users.terms.never).toBe(1); // bob
    expect(q.range.unit).toBe('day');
    expect(q.range.trailing).toBe(7);
  });

  it('buckets by minute for minutes=60|1440', async () => {
    const { t, admin, alice, bob } = setup();
    const THIS_MIN = Math.floor(NOW / MINUTE_MS) * MINUTE_MS;
    attempt(t, alice.id, THIS_MIN + 5, { correct: 1 });
    attempt(t, alice.id, THIS_MIN - 3 * MINUTE_MS + 10);
    attempt(t, bob.id, THIS_MIN - 10 * MINUTE_MS);
    attempt(t, bob.id, THIS_MIN - 2 * 60 * MINUTE_MS); // outside the hour, inside the day
    message(t, bob.id, 'lobby', THIS_MIN - MINUTE_MS);

    const h = (await get(t, '/api/admin/analytics?minutes=60', admin.cookie)).body;
    expect(h.range).toMatchObject({ unit: 'minute', bucketMs: MINUTE_MS, trailing: 15, days: 0 });
    expect(h.range.dayStarts).toHaveLength(60);
    expect(h.range.dayStarts[59]).toBe(THIS_MIN);
    expect(h.play.tossupsPerDay[59]).toBe(1);
    expect(h.play.tossupsPerDay[56]).toBe(1);
    expect(h.play.tossupsPerDay[49]).toBe(1);
    expect(h.play.tossups.heard).toBe(3);
    expect(h.chat.messagesPerDay.lobby[58]).toBe(1);
    expect(h.users.dau[59]).toBe(1); // alice this minute
    expect(h.users.wau[59]).toBe(2); // alice + bob in the trailing 15 minutes
    expect(h.users.activeInRange).toBe(2);
    expect(h.users.retention.d1.cohort).toBe(0);

    const d = (await get(t, '/api/admin/analytics?minutes=1440', admin.cookie)).body;
    expect(d.range.dayStarts).toHaveLength(1440);
    expect(d.play.tossups.heard).toBe(4);
    expect(d.play.tossupsPerDay[1439 - 120]).toBe(1);
  });

  it('rejects bad minute ranges and mixing days with minutes', async () => {
    const { t, admin } = setup();
    expect((await get(t, '/api/admin/analytics?minutes=30', admin.cookie)).status).toBe(400);
    expect((await get(t, '/api/admin/analytics?minutes=60&days=7', admin.cookie)).status).toBe(400);
  });

  it('caches minute views apart from day views, for 30 seconds', async () => {
    const { t, admin } = setup();
    const puts: Array<[string, string | null]> = [];
    const cache = {
      async match() {
        return undefined;
      },
      async put(k: Request, r: Response) {
        puts.push([k.url, r.headers.get('cache-control')]);
      },
    } as unknown as Cache;
    const call = (path: string) =>
      handleAdminAnalytics(req(path, admin.cookie), d1Store(t.db), t.db, { ip: '', colo: '', now: NOW }, cache);
    await call('/api/admin/analytics?minutes=60');
    await call('/api/admin/analytics?days=7');
    expect(puts[0]![0]).toContain('minutes=60');
    expect(puts[0]![1]).toBe('public, max-age=30');
    expect(puts[1]![0]).toContain('days=7');
    expect(puts[1]![1]).toBe('public, max-age=300');
  });

  it('computes D1/D7 retention from activity N days after signup', async () => {
    const { t, admin } = setup();
    const carol = addUser(t, 'carol', { createdAt: TODAY - 9 * DAY_MS });
    const dave = addUser(t, 'dave', { createdAt: TODAY - 9 * DAY_MS });
    attempt(t, carol.id, TODAY - 8 * DAY_MS); // day 1
    attempt(t, carol.id, TODAY - 2 * DAY_MS); // day 7
    message(t, dave.id, 'lobby', TODAY - 8 * DAY_MS + 5000); // day 1 only
    const r = (await get(t, '/api/admin/analytics?days=30', admin.cookie)).body;
    expect(r.users.retention.d1).toEqual({ cohort: 3, retained: 2 }); // alice signed up too
    expect(r.users.retention.d7).toEqual({ cohort: 3, retained: 1 });
  });
});

describe('bots', () => {
  it('excludes bot activity by default and includes it with bots=1', async () => {
    const { t, admin, alice, bot } = setup();
    message(t, alice.id, 'lobby', TODAY + 10);
    message(t, bot.id, 'lobby', TODAY + 20);
    message(t, bot.id, 'room:ABCD', TODAY + 30);
    attempt(t, bot.id, TODAY + 40);
    t.raw
      .prepare(
        `INSERT INTO quickplay_matches (kind, entrant_a_user_id, entrant_b_user_id, state, created_at)
         VALUES ('public', ?, ?, 'finished', ?), ('public', ?, NULL, 'pending', ?)`,
      )
      .run(alice.id, bot.id, TODAY + 50, bot.id, TODAY + 60);

    const h = (await get(t, '/api/admin/analytics?days=7', admin.cookie)).body;
    expect(h.range.bots).toBe(false);
    expect(h.chat.messagesPerDay.lobby[6]).toBe(1);
    expect(h.chat.messagesPerDay.room[6]).toBe(0);
    expect(h.play.tossupsPerDay[6]).toBe(0);
    expect(h.play.quickPlayPerDay[6]).toBe(1); // human-vs-bot counts, bot-only does not
    expect(h.users.dau[6]).toBe(1);
    const humans = h.users.total;

    const b = (await get(t, '/api/admin/analytics?days=7&bots=1', admin.cookie)).body;
    expect(b.range.bots).toBe(true);
    expect(b.chat.messagesPerDay.lobby[6]).toBe(2);
    expect(b.chat.messagesPerDay.room[6]).toBe(1);
    expect(b.play.tossupsPerDay[6]).toBe(1);
    expect(b.play.quickPlayPerDay[6]).toBe(2);
    expect(b.users.dau[6]).toBe(2);
    expect(b.users.total).toBeGreaterThan(humans);
  });

  it('counts reports and current mutes, humans only by default', async () => {
    const { t, admin, alice, bob, bot } = setup();
    message(t, bob.id, 'lobby', TODAY - DAY_MS);
    t.raw
      .prepare(
        `INSERT INTO chat_reports (message_id, reporter_id, reason, created_at, resolved_at, resolution)
         VALUES (1, ?, 'spam', ?, ?, 'muted'), (1, ?, 'spam', ?, NULL, NULL)`,
      )
      .run(alice.id, TODAY - DAY_MS, TODAY + 5, bot.id, TODAY);
    t.raw.prepare('UPDATE users SET chat_muted_until = ? WHERE id IN (?, ?)').run(NOW + DAY_MS, bob.id, bot.id);

    const h = (await get(t, '/api/admin/analytics?days=7', admin.cookie)).body;
    expect(h.chat.reportsOpenedPerDay[5]).toBe(1);
    expect(h.chat.reportsResolvedPerDay[6]).toBe(1);
    expect(h.chat.resolutions.muted).toBe(1);
    expect(h.chat.openReportsNow).toBe(0);
    expect(h.chat.mutedNow).toBe(1);

    const b = (await get(t, '/api/admin/analytics?days=7&bots=1', admin.cookie)).body;
    expect(b.chat.openReportsNow).toBe(1);
    expect(b.chat.mutedNow).toBe(2);
  });
});
