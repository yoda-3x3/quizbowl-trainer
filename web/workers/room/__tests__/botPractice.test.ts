import { describe, expect, it } from 'vitest';
import { BOT_ROSTER } from '../botRoster';
import {
  BACKFILL_BASE,
  BOT_PRACTICE_MAX_PER_TICK,
  DAY_MS,
  PRACTICE_TICK_MS,
  backfillRows,
  botJoinedAt,
  botPracticeBackfillSql,
  botPracticeTick,
  practiceBetween,
  practiceBotFromSeed,
  practicePersona,
  recordBotPractice,
  rowCode,
  sessionsOnDay,
  localDayOf,
} from '../botPractice';
import { computeTags, toStatAttempt, type CategoryStatsRow, type ProfileStore, type StatAttemptRow } from '../profile';
import { CATEGORIES } from '../../../src/types';

const bots = BOT_ROSTER.map((b, i) => ({ userId: i + 1, username: b.username, elo: b.elo }));

function aggregate(rows: StatAttemptRow[]): CategoryStatsRow[] {
  const by = new Map<string, CategoryStatsRow>();
  for (const r of rows) {
    const c = by.get(r.category) ?? {
      userId: 1, category: r.category, heard: 0, correct: 0, tossups: 0,
      powers: 0, negs: 0, buzzSum: 0, buzzN: 0, updatedAt: 0,
    };
    c.heard++;
    if (r.correct) c.correct++;
    if (r.isTossup) c.tossups++;
    if (r.powered) c.powers++;
    if (r.neg) c.negs++;
    if (r.buzzPermille != null) { c.buzzSum += r.buzzPermille; c.buzzN++; }
    by.set(r.category, c);
  }
  return [...by.values()];
}

describe('bot practice persona', () => {
  it('is stable per username and uses real categories', () => {
    const seed = BOT_ROSTER[0]!;
    const a = practicePersona(practiceBotFromSeed(seed));
    const b = practicePersona(practiceBotFromSeed(seed));
    expect(a).toEqual(b);
    for (const c of [...a.strong, ...a.weak]) expect(CATEGORIES).toContain(c);
    expect(a.strong.some((c) => a.weak.includes(c))).toBe(false);
    expect(a.pDay).toBeGreaterThan(0);
    expect(a.pDay).toBeLessThanOrEqual(0.75);
  });

  it('plays sessions in local after-school or weekend hours', () => {
    const p = practicePersona(practiceBotFromSeed(BOT_ROSTER[3]!));
    const day0 = localDayOf(p, BACKFILL_BASE);
    let total = 0;
    for (let d = day0 - 30; d < day0; d++) {
      for (const s of sessionsOnDay(p, d)) {
        total++;
        const localHour = ((s.start + p.utcOffsetHours * 3600_000) % DAY_MS) / 3600_000;
        expect(localHour).toBeGreaterThanOrEqual(10);
      }
    }
    expect(total).toBeGreaterThan(0);
  });
});

describe('bot practice events', () => {
  it('produce valid upload rows (the same validation an upload goes through)', () => {
    const p = practicePersona(practiceBotFromSeed(BOT_ROSTER[5]!));
    const events = practiceBetween(p, BACKFILL_BASE - 14 * DAY_MS, BACKFILL_BASE);
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) {
      expect(e.questionId).toMatch(/^[0-9a-f]{24}$/);
      expect(e.id.startsWith(e.questionId)).toBe(true);
      expect(toStatAttempt(e, BACKFILL_BASE)).not.toBeNull();
    }
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
  });

  it('gives most bots category tags after the backfill', () => {
    let withStats = 0;
    let joinedEarly = 0;
    let withTags = 0;
    BOT_ROSTER.forEach((seed, i) => {
      const rows = backfillRows(seed, i);
      // Bots that joined in the last few days before the base start from the cron.
      if (botJoinedAt(i) < BACKFILL_BASE - 7 * DAY_MS) {
        joinedEarly++;
        if (rows.length > 0) withStats++;
      }
      for (const r of rows) expect(r.at).toBeGreaterThanOrEqual(botJoinedAt(i));
      if (computeTags(1, aggregate(rows), new Map()).length > 0) withTags++;
    });
    expect(joinedEarly).toBeGreaterThan(90);
    expect(withStats).toBe(joinedEarly);
    expect(withTags).toBeGreaterThan(BOT_ROSTER.length / 2);
  });
});

describe('bot practice cron', () => {
  it('is deterministic per slot and capped', () => {
    const now = BACKFILL_BASE + 20 * 3600_000 + 3000; // 20:00Z, US evening
    const a = botPracticeTick(bots, now);
    const b = botPracticeTick(bots, now + 60_000);
    expect(a.map((x) => x.rows.map((r) => r.clientId))).toEqual(b.map((x) => x.rows.map((r) => r.clientId)));
    expect(a.length).toBeLessThanOrEqual(BOT_PRACTICE_MAX_PER_TICK);
    const slotEnd = Math.floor(now / PRACTICE_TICK_MS) * PRACTICE_TICK_MS;
    for (const batch of a) for (const r of batch.rows) expect(r.at).toBeLessThanOrEqual(slotEnd);
  });

  it('records some practice over a day', () => {
    let rows = 0;
    for (let t = 0; t < 144; t++) {
      for (const b of botPracticeTick(bots, BACKFILL_BASE + t * PRACTICE_TICK_MS + 1000)) rows += b.rows.length;
    }
    expect(rows).toBeGreaterThan(100);
  });

  it('records through ProfileStore.recordAttempts and survives a failing batch', async () => {
    const calls: number[] = [];
    const store = {
      async recordAttempts(userId: number, rows: StatAttemptRow[]) {
        calls.push(userId);
        if (calls.length === 1) throw new Error('boom');
        return rows.length;
      },
    } as unknown as ProfileStore;
    let now = BACKFILL_BASE + 21 * 3600_000 + 1000;
    while (botPracticeTick(bots, now).length < 2) now += PRACTICE_TICK_MS;
    const expected = botPracticeTick(bots, now);
    const n = await recordBotPractice(store, bots, now);
    expect(calls).toEqual(expected.map((b) => b.userId));
    expect(n).toBe(expected.slice(1).reduce((s, b) => s + b.rows.length, 0));
  });
});

describe('backfill migration', () => {
  it('matches the committed 0020 migration', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const file = fileURLToPath(String(new URL('../migrations/0020_bot_practice_backfill.sql', import.meta.url)));
    const committed = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    expect(committed).toBe(botPracticeBackfillSql());
  });

  it('only touches bot accounts', () => {
    const sql = botPracticeBackfillSql();
    const inserts = sql.split('INSERT OR IGNORE INTO stat_attempts').length - 1;
    const guarded = sql.split("AND u.role = 'bot';").length - 1;
    expect(inserts).toBeGreaterThan(0);
    expect(guarded).toBe(inserts);
    expect(sql).toContain("JOIN users u ON u.id = s.user_id AND u.role = 'bot'");
  });

  it('row codes round-trip the stored flags', () => {
    const p = practicePersona(practiceBotFromSeed(BOT_ROSTER[7]!));
    const rows = practiceBetween(p, BACKFILL_BASE - 20 * DAY_MS, BACKFILL_BASE)
      .map((e) => toStatAttempt(e, BACKFILL_BASE)!)
      .filter(Boolean);
    const points = [0, 10, 10, 15, -5, 10, 0];
    for (const r of rows) expect(r.points).toBe(points[rowCode(r)]);
  });
});
