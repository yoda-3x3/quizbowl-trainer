/**
 * Bot practice (botPractice.ts): the seeded generator, the cron tick, the
 * generated 0020 backfill, and the public-profile parity it exists for.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { d1Store } from '../auth';
import { d1RatingStore } from '../ratings';
import { d1ProfileStore, handleProfiles, toStatAttempt, type StatAttemptRow } from '../profile';
import { PUBLIC_ACHIEVEMENTS } from '../achievements';
import { d1UserDataStore, resolveAchievements } from '../userData';
import { BOT_ROSTER } from '../botRoster';
import { BOT_LEVELS } from '../bots';
import {
  BACKFILL_BASE,
  BOT_PRACTICE_MAX_PER_TICK,
  DAY_MS,
  MAX_SESSION_MS,
  PRACTICE_TICK_MS,
  backfillRows,
  botJoinedAt,
  botPracticeBackfillSql,
  botPracticeTick,
  localDayOf,
  practiceBetween,
  practiceBotFromSeed,
  practicePersona,
  recordBotPractice,
  rowCode,
  sessionEvents,
  sessionsOnDay,
} from '../botPractice';
import { CATEGORIES, SUBCATEGORIES, type AttemptEvent } from '../../../src/types';
import { T0, addTeam, addUser, makeTestDb, req, setTeam } from './chatTestDb';

const SEED = BOT_ROSTER.find((b) => b.username === 'great_stink_1858')!;
const persona = () => practicePersona(practiceBotFromSeed(SEED));
const ALL_BOTS = BOT_ROSTER.map((b, i) => ({ userId: i + 1, username: b.username, elo: b.elo }));

/** Every event this persona plays over `days` days from the backfill base. */
function manyEvents(p = persona(), days = 120): AttemptEvent[] {
  return practiceBetween(p, BACKFILL_BASE - days * DAY_MS, BACKFILL_BASE);
}

describe('persona', () => {
  it('is stable per bot and differs between bots', () => {
    expect(persona()).toEqual(persona());
    const other = practicePersona(practiceBotFromSeed(BOT_ROSTER[0]!));
    expect(other).not.toEqual(persona());
  });

  it('builds on the bot level, with stronger and weaker categories', () => {
    const p = persona();
    const base = BOT_LEVELS[p.level];
    expect(p.strong.length).toBeGreaterThanOrEqual(1);
    expect(p.weak.length).toBeGreaterThanOrEqual(1);
    for (const c of p.strong) expect(p.skill[c].pKnow).toBeGreaterThan(base.pKnow);
    for (const c of p.weak) expect(p.skill[c].pKnow).toBeLessThan(base.pKnow);
    for (const c of p.strong) expect(p.skill[c].buzzMean).toBeLessThan(base.buzzMean);
    expect(new Set([...p.strong, ...p.weak]).size).toBe(p.strong.length + p.weak.length);
    expect([-5, -6, -7, -8]).toContain(p.utcOffsetHours);
  });
});

describe('sessions', () => {
  it('are deterministic and land in the local daytime', () => {
    const p = persona();
    for (let d = localDayOf(p, BACKFILL_BASE) - 30; d < localDayOf(p, BACKFILL_BASE); d++) {
      const s = sessionsOnDay(p, d);
      expect(sessionsOnDay(p, d)).toEqual(s);
      for (const x of s) {
        const localHour = ((x.start + p.utcOffsetHours * 3_600_000) % DAY_MS) / 3_600_000;
        expect(localHour).toBeGreaterThanOrEqual(10);
        expect(localHour).toBeLessThan(24);
        const ev = sessionEvents(p, x);
        expect(sessionEvents(p, x)).toEqual(ev);
        expect(ev[ev.length - 1]!.at - x.start).toBeLessThan(MAX_SESSION_MS);
      }
    }
  });

  it('produce events shaped like the client log, accepted by the upload validator', () => {
    const events = manyEvents();
    expect(events.length).toBeGreaterThan(200);
    for (const e of events) {
      expect(CATEGORIES).toContain(e.category);
      expect(SUBCATEGORIES[e.category]).toContain(e.subcategory);
      expect(e.questionId).toMatch(/^[0-9a-f]{24}$/);
      // Same id format as Tossup (`${id}-${ms}`) and Bonus (`${id}-${part}-${ms}`).
      expect(e.id).toMatch(e.mode === 'bonus' ? /^[0-9a-f]{24}-[0-2]-\d{13}$/ : /^[0-9a-f]{24}-\d{13}$/);
      expect(e.id.endsWith(`-${e.at}`)).toBe(true);
      expect(['tossup', 'bonus']).toContain(e.mode);
      const row = toStatAttempt(e, BACKFILL_BASE);
      expect(row).not.toBeNull();
      expect([0, 1, 2, 3, 4, 5, 6]).toContain(rowCode(row!));
    }
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
    expect(events.some((e) => e.mode === 'bonus')).toBe(true);
  });

  it('follow the skill model: strong categories beat weak ones, power and negs happen', () => {
    const p = persona();
    const rows = manyEvents(p, 400).map((e) => toStatAttempt(e, BACKFILL_BASE)!);
    const acc = (cats: string[]) => {
      const r = rows.filter((x) => cats.includes(x.category) && x.isTossup);
      return r.filter((x) => x.correct).length / r.length;
    };
    expect(acc(p.strong)).toBeGreaterThan(acc(p.weak) + 0.1);
    const tossups = rows.filter((r) => r.isTossup);
    expect(tossups.some((r) => r.powered)).toBe(true);
    expect(tossups.some((r) => r.neg)).toBe(true);
    // Overall accuracy sits near the level's pKnow.
    const overall = tossups.filter((r) => r.correct).length / tossups.length;
    expect(Math.abs(overall - BOT_LEVELS[p.level].pKnow)).toBeLessThan(0.15);
  });

  it('a stronger bot is more accurate and buzzes earlier than a weaker one', () => {
    const strong = BOT_ROSTER.find((b) => b.username === 'bebe_barron_forbidden')!; // 2434
    const weak = BOT_ROSTER.find((b) => b.username === 'carrington_event_1859')!; // 218
    const stats = (seed: typeof strong) => {
      const rows = manyEvents(practicePersona({ ...practiceBotFromSeed(seed), matches: 60 }), 300)
        .map((e) => toStatAttempt(e, BACKFILL_BASE)!)
        .filter((r) => r.isTossup);
      const buzzes = rows.filter((r) => r.buzzPermille !== null).map((r) => r.buzzPermille!);
      return {
        acc: rows.filter((r) => r.correct).length / rows.length,
        buzz: buzzes.reduce((a, b) => a + b, 0) / buzzes.length,
      };
    };
    const s = stats(strong);
    const w = stats(weak);
    expect(s.acc).toBeGreaterThan(w.acc + 0.3);
    expect(s.buzz).toBeLessThan(w.buzz);
  });
});

describe('cron tick', () => {
  it('records only sessions that ended in the slot that just closed, the same on a re-fire', () => {
    let seen = 0;
    for (let t = 0; t < 144; t++) {
      const now = BACKFILL_BASE + t * PRACTICE_TICK_MS + 7_000;
      const batches = botPracticeTick(ALL_BOTS, now);
      expect(botPracticeTick(ALL_BOTS, now + 60_000)).toEqual(batches);
      expect(batches.length).toBeLessThanOrEqual(BOT_PRACTICE_MAX_PER_TICK);
      const slotEnd = Math.floor(now / PRACTICE_TICK_MS) * PRACTICE_TICK_MS;
      for (const b of batches) {
        const last = Math.max(...b.rows.map((r) => r.at));
        expect(last).toBeGreaterThan(slotEnd - PRACTICE_TICK_MS);
        expect(last).toBeLessThanOrEqual(slotEnd);
        seen++;
      }
    }
    // A day of ticks has some practice in it, but not every bot every tick.
    expect(seen).toBeGreaterThan(20);
    expect(seen).toBeLessThan(400);
  });

  it('respects the per-tick cap', () => {
    let maxSeen = 0;
    for (let t = 0; t < 144 * 3; t++) {
      const n = botPracticeTick(ALL_BOTS, BACKFILL_BASE + t * PRACTICE_TICK_MS, 1).length;
      maxSeen = Math.max(maxSeen, n);
    }
    expect(maxSeen).toBe(1);
  });

  it('the cap (sized for the D1 query budget) drops no session over two weeks', () => {
    let peak = 0;
    for (let t = 0; t < 144 * 14; t++) {
      const now = BACKFILL_BASE + t * PRACTICE_TICK_MS + 1_000;
      peak = Math.max(peak, botPracticeTick(ALL_BOTS, now, Infinity).length);
    }
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(BOT_PRACTICE_MAX_PER_TICK);
  });

  it('writes through ProfileStore.recordAttempts', async () => {
    const calls: Array<{ userId: number; rows: StatAttemptRow[]; now: number }> = [];
    const store = {
      async recordAttempts(userId: number, rows: StatAttemptRow[], now: number) {
        calls.push({ userId, rows, now });
        return rows.length;
      },
    } as unknown as Parameters<typeof recordBotPractice>[0];
    let total = 0;
    for (let t = 0; t < 144; t++) {
      total += await recordBotPractice(store, ALL_BOTS, BACKFILL_BASE + t * PRACTICE_TICK_MS);
    }
    expect(total).toBeGreaterThan(0);
    expect(calls.reduce((s, c) => s + c.rows.length, 0)).toBe(total);
  });
});

describe('backfill (0020)', () => {
  const sql = readFileSync(
    fileURLToPath(new URL('../migrations/0020_bot_practice_backfill.sql', import.meta.url).href),
    'utf8',
  );
  const seedSql = readFileSync(
    fileURLToPath(new URL('../migrations/0011_bots.sql', import.meta.url).href),
    'utf8',
  );

  it('matches the generator exactly and stays under 1 MB', () => {
    expect(sql.replace(/\r\n/g, '\n')).toBe(botPracticeBackfillSql());
    expect(sql.length).toBeLessThan(1_000_000);
    expect(sql.toLowerCase()).not.toMatch(/simulat|fake|synthetic/);
  });

  it('uses the join dates of the bot seed', () => {
    BOT_ROSTER.forEach((b, i) => {
      expect(seedSql).toContain(`VALUES ('${b.username}', '!', 'bot', ${botJoinedAt(i)});`);
    });
  });

  it('gives most bots a history that starts after they joined, sized by activity', () => {
    let withRows = 0;
    BOT_ROSTER.forEach((b, i) => {
      const rows = backfillRows(b, i);
      for (const r of rows) {
        expect(r.at).toBeGreaterThanOrEqual(botJoinedAt(i));
        expect(r.at).toBeLessThanOrEqual(BACKFILL_BASE);
      }
      if (rows.length > 0) withRows++;
    });
    expect(withRows).toBeGreaterThan(BOT_ROSTER.length * 0.85);
  });
});

describe('public profile parity (D1)', () => {
  async function profileOf(t: ReturnType<typeof makeTestDb>, id: number) {
    const res = await handleProfiles(
      req(`/api/profile/${id}`, null),
      d1Store(t.db),
      d1RatingStore(t.db),
      d1ProfileStore(t.db),
      { ip: '1.1.1.1', colo: 'local', now: T0 },
      async (uid) => (await resolveAchievements(d1UserDataStore(t.db), uid, T0)).achievements,
    );
    expect(res?.status).toBe(200);
    return ((await res!.json()) as { profile: Record<string, any> }).profile;
  }

  const keys = (o: unknown) => Object.keys(o as object).sort();

  it('a bot and a practising person expose the same fields, both filled in', async () => {
    const t = makeTestDb();
    const botId = Number(
      (t.raw.prepare("SELECT id FROM users WHERE username = ? AND role = 'bot'").get(SEED.username) as { id: number }).id,
    );
    // The person uploads practice through the public endpoint.
    const human = addUser(t, 'hugh');
    setTeam(t, human.id, addTeam(t, 'Hugh High'));
    const theirs = manyEvents(practicePersona({ username: 'hugh', strength: 1700, matches: 60 }), 60);
    for (let i = 0; i < theirs.length; i += 200) {
      const res = await handleProfiles(
        req('/api/stats/attempts', human.cookie, { body: { events: theirs.slice(i, i + 200) } }),
        d1Store(t.db),
        d1RatingStore(t.db),
        d1ProfileStore(t.db),
        { ip: '1.1.1.1', colo: 'local', now: T0 },
      );
      expect(res?.status).toBe(200);
    }
    t.raw
      .prepare('INSERT OR REPLACE INTO player_ratings (user_id, elo, wins, losses, updated_at) VALUES (?, 1500, 5, 2, ?)')
      .run(human.id, T0);

    const hp = await profileOf(t, human.id);
    const bp = await profileOf(t, botId);
    expect(keys(bp)).toEqual(keys(hp));
    for (const p of [bp, hp]) {
      expect(p.categories.length).toBeGreaterThan(3);
      expect(p.tags.length).toBeGreaterThan(0);
      expect(p.recent_attempts.length).toBeGreaterThan(0);
      expect(p.totals.heard).toBeGreaterThan(50);
    }
    expect(keys(bp.categories[0])).toEqual(keys(hp.categories[0]));
    expect(keys(bp.recent_attempts[0])).toEqual(keys(hp.recent_attempts[0]));
    expect(keys(bp.tags[0])).toEqual(keys(hp.tags[0]));
    expect(keys(bp.totals)).toEqual(keys(hp.totals));
    expect(keys(bp.team)).toEqual(keys(hp.team));
    expect(JSON.stringify(bp)).not.toMatch(/bot|role|simulat/i);

    // Public achievements stay the match-result set, for both.
    const publicIds = new Set(PUBLIC_ACHIEVEMENTS.map((a) => a.id));
    for (const p of [bp, hp]) {
      for (const a of p.achievements as Array<{ id: string }>) expect(publicIds.has(a.id)).toBe(true);
    }
  });

  it('the cron adds to a bot profile through the same store', async () => {
    const t = makeTestDb();
    const bots = (t.raw
      .prepare(
        `SELECT u.id, u.username, COALESCE(r.elo, 1200) AS elo FROM users u
           LEFT JOIN player_ratings r ON r.user_id = u.id WHERE u.role = 'bot'`,
      )
      .all() as Array<{ id: number; username: string; elo: number }>).map((b) => ({
      userId: Number(b.id),
      username: String(b.username),
      elo: Number(b.elo),
    }));
    // Find a tick (in the real 2030 test clock) where somebody finishes a session.
    let now = T0;
    let batches = botPracticeTick(bots, now);
    while (batches.length === 0) {
      now += PRACTICE_TICK_MS;
      batches = botPracticeTick(bots, now);
    }
    const target = batches[0]!;
    const before = await profileOf(t, target.userId);
    const inserted = await recordBotPractice(d1ProfileStore(t.db), bots, now);
    expect(inserted).toBe(batches.reduce((s, b) => s + b.rows.length, 0));
    // A re-fired tick inserts nothing new.
    expect(await recordBotPractice(d1ProfileStore(t.db), bots, now + 1000)).toBe(0);
    const after = await profileOf(t, target.userId);
    expect(after.totals.heard).toBe(before.totals.heard + target.rows.length);
    expect(after.recent_attempts[0].at).toBe(Math.max(...target.rows.map((r) => r.at)));
  });
});
