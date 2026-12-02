/**
 * Account sync (/api/me/data/*) and achievements (/api/me/achievements and
 * the public profile), against the real migrations on node:sqlite.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { d1Store } from '../auth';
import { d1RatingStore } from '../ratings';
import { d1ProfileStore, handleProfiles } from '../profile';
import {
  ACHIEVEMENTS,
  PUBLIC_ACHIEVEMENTS,
  bestStreak,
  earnedAchievements,
  nextUp,
  progressToward,
  publicAchievements,
  type AchievementStats,
} from '../achievements';
import {
  KIND_LIMITS,
  d1UserDataStore,
  handleUserData,
  prepareWrite,
  resolveAchievements,
  statsFrom,
  validKey,
} from '../userData';
import { DAY, T0, addUser, makeTestDb, req, someBot, type TestDb } from './chatTestDb';

const ZERO: AchievementStats = {
  heard: 0,
  correct: 0,
  powers: 0,
  categoriesPlayed: 0,
  categoriesStrong: 0,
  bestStreakDays: 0,
  ratedWins: 0,
  quickPlayWins: 0,
};

let t: TestDb;
let now: number;

function deps() {
  return { auth: d1Store(t.db), store: d1UserDataStore(t.db), ctx: { ip: '1.1.1.1', colo: 'local', now } };
}

async function call(path: string, cookie: string | null, init: { method?: string; body?: unknown } = {}) {
  const res = await handleUserData(req(path, cookie, init), deps());
  if (!res) throw new Error(`unrouted ${path}`);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

beforeEach(() => {
  t = makeTestDb();
  now = T0;
});

describe('achievements (pure)', () => {
  it('earns nothing from zero and everything a threshold clears', () => {
    expect(earnedAchievements(ZERO)).toEqual([]);
    const ids = earnedAchievements({ ...ZERO, heard: 1000, powers: 1, ratedWins: 10 });
    expect(ids).toEqual(['heard-100', 'heard-1000', 'power-1', 'win-1', 'win-10']);
  });

  it('every achievement has a unique id, an icon and a kanji glyph', () => {
    const ids = new Set(ACHIEVEMENTS.map((a) => a.id));
    expect(ids.size).toBe(ACHIEVEMENTS.length);
    for (const a of ACHIEVEMENTS) {
      expect(a.icon.length).toBeGreaterThan(0);
      expect(a.glyph).toMatch(/^[一-鿿]+$/);
      expect(a.threshold).toBeGreaterThan(0);
    }
    expect(ACHIEVEMENTS.find((a) => a.id === 'heard-100')?.glyph).toBe('百');
    expect(ACHIEVEMENTS.find((a) => a.id === 'heard-1000')?.glyph).toBe('千');
    expect(ACHIEVEMENTS.find((a) => a.id === 'heard-10000')?.glyph).toBe('萬');
  });

  it('bestStreak finds the longest consecutive run, ignoring order and repeats', () => {
    expect(bestStreak([])).toBe(0);
    expect(bestStreak([5])).toBe(1);
    expect(bestStreak([9, 1, 2, 3, 3, 7, 8])).toBe(3);
    expect(bestStreak([10, 11, 12, 13, 1])).toBe(4);
  });

  it('nextUp lists the first unearned per group; progress is capped at 1', () => {
    const next = nextUp({ ...ZERO, heard: 150 });
    expect(next.find((a) => a.group === 'heard')?.id).toBe('heard-1000');
    expect(next.find((a) => a.group === 'powers')?.id).toBe('power-1');
    const a = ACHIEVEMENTS.find((x) => x.id === 'heard-100')!;
    expect(progressToward(a, { ...ZERO, heard: 50 }).share).toBe(0.5);
    expect(progressToward(a, { ...ZERO, heard: 500 }).share).toBe(1);
  });

  it('statsFrom sums categories and counts played/strong ones', () => {
    const row = (category: string, heard: number, correct: number) => ({
      userId: 1,
      category,
      heard,
      correct,
      tossups: heard,
      powers: 2,
      negs: 0,
      buzzSum: 0,
      buzzN: 0,
      updatedAt: 0,
    });
    const s = statsFrom([row('History', 30, 25), row('Science', 9, 1)], [1, 2], 3, 1);
    expect(s).toEqual({
      heard: 39,
      correct: 26,
      powers: 4,
      categoriesPlayed: 1,
      categoriesStrong: 1,
      bestStreakDays: 2,
      ratedWins: 3,
      quickPlayWins: 1,
    });
  });
});

describe('public achievements (pure)', () => {
  it('are exactly the match-result ones', () => {
    expect(PUBLIC_ACHIEVEMENTS.length).toBeGreaterThan(0);
    expect(PUBLIC_ACHIEVEMENTS.every((a) => a.stat === 'ratedWins' || a.stat === 'quickPlayWins')).toBe(true);
    expect(ACHIEVEMENTS.filter((a) => a.stat === 'ratedWins' || a.stat === 'quickPlayWins')).toEqual(
      PUBLIC_ACHIEVEMENTS,
    );
  });

  it('publicAchievements drops practice-stat and unknown ids, keeping order and fields', () => {
    const rows = [
      { id: 'heard-100', unlocked_at: 1 },
      { id: 'win-1', unlocked_at: 2 },
      { id: 'streak-3', unlocked_at: 3 },
      { id: 'retired', unlocked_at: 4 },
      { id: 'qp-1', unlocked_at: 5 },
    ];
    expect(publicAchievements(rows)).toEqual([
      { id: 'win-1', unlocked_at: 2 },
      { id: 'qp-1', unlocked_at: 5 },
    ]);
  });
});

describe('prepareWrite / validKey', () => {
  it('validates keys and values', () => {
    expect(validKey('ok key')).toBe(true);
    expect(validKey('')).toBe(false);
    expect(validKey('a\nb')).toBe(false);
    expect(validKey('x'.repeat(161))).toBe(false);
    expect(prepareWrite('notes', { key: 'k' }, now)).toBe('value is required');
    expect(prepareWrite('nope', { key: 'k', value: 1 }, now)).toBe('unknown kind');
    const tooBig = 'x'.repeat(KIND_LIMITS.notes!.maxValueBytes);
    expect(prepareWrite('notes', { key: 'k', value: tooBig }, now)).toMatch(/too large/);
    let deep: unknown = 1;
    for (let i = 0; i < 20; i++) deep = [deep];
    expect(prepareWrite('notes', { key: 'k', value: deep }, now)).toMatch(/nested/);
  });

  it('clamps a future updatedAt to now and defaults a missing one', () => {
    const w = prepareWrite('notes', { key: 'k', value: { a: 1 }, updatedAt: now + 99_999 }, now);
    expect(typeof w).toBe('object');
    expect((w as { updatedAt: number }).updatedAt).toBe(now);
    const w2 = prepareWrite('notes', { key: 'k', value: 'x', updatedAt: now - 5 }, now);
    expect((w2 as { updatedAt: number }).updatedAt).toBe(now - 5);
    expect((prepareWrite('notes', { key: 'k', value: 'x' }, now) as { updatedAt: number }).updatedAt).toBe(now);
  });
});

describe('/api/me/data', () => {
  it('needs a session', async () => {
    expect((await call('/api/me/data/notes', null)).status).toBe(401);
    expect((await call('/api/me/achievements', null)).status).toBe(401);
  });

  it('rejects unknown kinds and leaves other paths unrouted', async () => {
    const a = addUser(t, 'ann');
    expect((await call('/api/me/data/secrets', a.cookie)).status).toBe(404);
    expect(await handleUserData(req('/api/me/else', a.cookie), deps())).toBeNull();
  });

  it('round-trips PUT, GET and DELETE, privately per user', async () => {
    const a = addUser(t, 'ann');
    const b = addUser(t, 'bob');
    const put = await call('/api/me/data/notes/' + encodeURIComponent('emily dickinson'), a.cookie, {
      method: 'PUT',
      body: { value: { text: 'dashes, "Because I could not stop"' }, updatedAt: now - 10 },
    });
    expect(put.status).toBe(200);
    expect(put.body.stored).toBe(true);

    const list = await call('/api/me/data/notes', a.cookie);
    expect(list.body.items).toEqual([
      { key: 'emily dickinson', value: { text: 'dashes, "Because I could not stop"' }, updated_at: now - 10 },
    ]);
    expect((await call('/api/me/data/notes', b.cookie)).body.items).toEqual([]);

    const del = await call('/api/me/data/notes/emily%20dickinson', a.cookie, { method: 'DELETE' });
    expect(del.body.deleted).toBe(true);
    expect((await call('/api/me/data/notes', a.cookie)).body.items).toEqual([]);
  });

  it('is last-write-wins on updatedAt', async () => {
    const a = addUser(t, 'ann');
    await call('/api/me/data/notes/k', a.cookie, { method: 'PUT', body: { value: 'new', updatedAt: now - 1 } });
    const stale = await call('/api/me/data/notes/k', a.cookie, {
      method: 'PUT',
      body: { value: 'old', updatedAt: now - 100 },
    });
    expect(stale.status).toBe(200);
    expect(stale.body.stored).toBe(false);
    expect((await call('/api/me/data/notes', a.cookie)).body.items[0].value).toBe('new');
  });

  it('batch-uploads with POST and enforces the item cap', async () => {
    const a = addUser(t, 'ann');
    const items = Array.from({ length: 8 }, (_, i) => ({ key: `w${i}`, value: { goal: i }, updatedAt: now - i }));
    const ok = await call('/api/me/data/plan', a.cookie, { body: { items } });
    expect(ok.status).toBe(200);
    expect(ok.body.stored).toBe(8);
    // Overwriting an existing key does not count against the cap.
    const again = await call('/api/me/data/plan/w0', a.cookie, { method: 'PUT', body: { value: { goal: 99 } } });
    expect(again.status).toBe(200);
    const over = await call('/api/me/data/plan/w8', a.cookie, { method: 'PUT', body: { value: {} } });
    expect(over.status).toBe(413);
    expect((await call('/api/me/data/plan', a.cookie)).body.items).toHaveLength(8);
  });

  it('enforces the per-kind byte cap', async () => {
    const a = addUser(t, 'ann');
    const big = 'x'.repeat(KIND_LIMITS.plan!.maxValueBytes - 10);
    const items = Array.from({ length: 4 }, (_, i) => ({ key: `p${i}`, value: big }));
    expect((await call('/api/me/data/plan', a.cookie, { body: { items } })).status).toBe(200);
    const more = await call('/api/me/data/plan/p4', a.cookie, { method: 'PUT', body: { value: big } });
    expect(more.status).toBe(413);
  });

  it('rejects malformed bodies and keys', async () => {
    const a = addUser(t, 'ann');
    expect((await call('/api/me/data/notes', a.cookie, { body: { items: 'nope' } })).status).toBe(400);
    expect((await call('/api/me/data/notes', a.cookie, { body: { items: [{ key: '', value: 1 }] } })).status).toBe(400);
    expect((await call('/api/me/data/notes/%E0%A4%A', a.cookie, { method: 'PUT', body: { value: 1 } })).status).toBe(400);
    const tooMany = Array.from({ length: 201 }, (_, i) => ({ key: `k${i}`, value: 1 }));
    expect((await call('/api/me/data/notes', a.cookie, { body: { items: tooMany } })).status).toBe(400);
    expect((await call('/api/me/data/notes', a.cookie, { method: 'PATCH' })).status).toBe(405);
  });
});

function seedAttempts(userId: number, days: number[], perDay: number, category = 'History') {
  const stmt = t.raw.prepare(
    `INSERT INTO stat_attempts (user_id, client_id, at, mode, category, correct, neg, powered,
       is_tossup, buzz_permille, points, created_at) VALUES (?, ?, ?, 'tossup', ?, 1, 0, 1, 1, 400, 15, ?)`,
  );
  let n = 0;
  for (const d of days) {
    for (let i = 0; i < perDay; i++) stmt.run(userId, `e${userId}-${n++}`, T0 - d * DAY + i, category, T0);
  }
  t.raw
    .prepare(
      `INSERT INTO user_category_stats (user_id, category, heard, correct, tossups, powers, negs, buzz_sum, buzz_n, updated_at)
       SELECT user_id, category, COUNT(*), SUM(correct), SUM(is_tossup), SUM(powered), SUM(neg),
              SUM(buzz_permille), COUNT(buzz_permille), ?
         FROM stat_attempts WHERE user_id = ? GROUP BY user_id, category
       ON CONFLICT (user_id, category) DO UPDATE SET heard = excluded.heard, correct = excluded.correct,
         tossups = excluded.tossups, powers = excluded.powers`,
    )
    .run(T0, userId);
}

describe('achievements (D1)', () => {
  it('derives from server stats and records the first unlock time once', async () => {
    const a = addUser(t, 'ann');
    seedAttempts(a.id, [0, 1, 2, 5], 30);
    const store = d1UserDataStore(t.db);
    const first = await resolveAchievements(store, a.id, now);
    expect(first.stats.heard).toBe(120);
    expect(first.stats.bestStreakDays).toBe(3);
    const ids = first.achievements.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(['heard-100', 'correct-50', 'power-1', 'power-25', 'streak-3', 'strong-1']));
    expect(first.achievements.every((x) => x.unlocked_at === now)).toBe(true);

    const later = await resolveAchievements(store, a.id, now + DAY);
    expect(later.achievements.find((x) => x.id === 'heard-100')?.unlocked_at).toBe(now);

    const api = await call('/api/me/achievements', a.cookie);
    expect(api.status).toBe(200);
    expect(api.body.achievements.map((x: { id: string }) => x.id)).toEqual(ids);
  });

  it('computes a bot exactly like a human with the same stats (public profile)', async () => {
    const human = addUser(t, 'hugh');
    const bot = someBot(t);
    // Same rated record for both.
    const wins = Number(
      (t.raw.prepare('SELECT wins FROM player_ratings WHERE user_id = ?').get(bot.id) as { wins: number }).wins,
    );
    t.raw
      .prepare('INSERT OR REPLACE INTO player_ratings (user_id, elo, wins, losses, updated_at) VALUES (?, 1200, ?, 0, ?)')
      .run(human.id, wins, T0);

    const profileOf = async (id: number) => {
      const res = await handleProfiles(
        req(`/api/profile/${id}`, null),
        d1Store(t.db),
        d1RatingStore(t.db),
        d1ProfileStore(t.db),
        { ip: '1.1.1.1', colo: 'local', now },
        async (uid) => (await resolveAchievements(d1UserDataStore(t.db), uid, now)).achievements,
      );
      expect(res?.status).toBe(200);
      return ((await res!.json()) as { profile: Record<string, unknown> }).profile;
    };
    const hp = await profileOf(human.id);
    const bp = await profileOf(bot.id);
    expect(Object.keys(bp).sort()).toEqual(Object.keys(hp).sort());
    expect(bp.achievements).toEqual(hp.achievements);
    expect(bp).not.toHaveProperty('role');
    expect(bp).not.toHaveProperty('is_bot');
  });

  it('public profiles list identical achievements for a bot and a practising human with the same match record', async () => {
    const human = addUser(t, 'hugh');
    const loser = addUser(t, 'lou');
    const bot = someBot(t);
    // The human has a big practice history; the bot's (0020 backfill) differs.
    seedAttempts(human.id, [0, 1, 2, 3, 4, 5, 6, 7], 20);
    // Same rating record for both.
    const setRating = t.raw.prepare(
      'INSERT OR REPLACE INTO player_ratings (user_id, elo, wins, losses, updated_at) VALUES (?, 1350, 12, 3, ?)',
    );
    setRating.run(human.id, T0);
    setRating.run(bot.id, T0);
    // Same Quick Play record for both.
    const qp = t.raw.prepare(
      `INSERT INTO quickplay_matches (kind, rated, entrant_a_user_id, entrant_b_user_id, winner_user_id, state, created_at, finished_at)
       VALUES ('public', 1, ?, ?, ?, 'finished', ?, ?)`,
    );
    for (const winner of [human.id, bot.id]) qp.run(loser.id, winner, winner, T0, T0);

    const profileOf = async (id: number) => {
      const res = await handleProfiles(
        req(`/api/profile/${id}`, null),
        d1Store(t.db),
        d1RatingStore(t.db),
        d1ProfileStore(t.db),
        { ip: '1.1.1.1', colo: 'local', now },
        async (uid) => (await resolveAchievements(d1UserDataStore(t.db), uid, now)).achievements,
      );
      expect(res?.status).toBe(200);
      return ((await res!.json()) as { profile: { achievements: Array<{ id: string; unlocked_at: number }> } })
        .profile;
    };
    const hp = await profileOf(human.id);
    const bp = await profileOf(bot.id);
    expect(hp.achievements.map((a) => a.id)).toEqual(['win-1', 'win-10', 'qp-1']);
    expect(bp.achievements).toEqual(hp.achievements);

    // A signed-in human viewing their own profile still gets the practice ones.
    const mine = await call('/api/me/achievements', human.cookie);
    const mineIds = mine.body.achievements.map((x: { id: string }) => x.id);
    expect(mineIds).toEqual(expect.arrayContaining(['heard-100', 'power-1', 'streak-7', 'win-10', 'qp-1']));
    // ...and those never leak onto the public profile, even after they're recorded.
    expect((await profileOf(human.id)).achievements).toEqual(hp.achievements);
  });

  it('a profile without a resolver still answers, with no achievements', async () => {
    const a = addUser(t, 'ann');
    const res = await handleProfiles(
      req(`/api/profile/${a.id}`, null),
      d1Store(t.db),
      d1RatingStore(t.db),
      d1ProfileStore(t.db),
      { ip: '1.1.1.1', colo: 'local', now },
    );
    const body = (await res!.json()) as { profile: { achievements: unknown[] } };
    expect(body.profile.achievements).toEqual([]);
  });
});
