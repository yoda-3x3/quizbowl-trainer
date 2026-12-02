/**
 * Bot practice: AI player accounts log solo practice the way people do, so a
 * bot's public profile (per-category stats, category tags, recent activity)
 * fills in exactly like a human's. Pure: no storage, no Date.now(); every
 * draw comes from a seeded RNG keyed by the bot's username and the day, so
 * the same bot plays the same sessions wherever this runs.
 *
 * The output is ordinary AttemptEvents (the client's practice log shape).
 * They go through `toStatAttempt` and `ProfileStore.recordAttempts`, the
 * same validation and the same store the `POST /api/stats/attempts` upload
 * uses, so accuracy, power rate, buzz point, tags and achievements derive
 * identically. Question ids look like QB Reader ids (24 hex chars) and event
 * ids follow the client's `${questionId}-${epochMs}` format.
 *
 * Each bot has a stable persona seeded from its username (the id is not the
 * same across databases; the username is): a home time zone in the US, how
 * often it practises (from its match activity), and per-category skill
 * built on its level from bots.ts (pKnow, buzz depth, neg rate) with a few
 * strong and weak categories, leaning toward its roster theme.
 *
 * Schedule: on a given local day a bot practises with probability `pDay`,
 * 1-3 sessions, in the after-school evening on weekdays and any daytime hour
 * on weekends. A session is 5-15 tossups or 2-4 bonuses. The cron records
 * every session that ENDS inside the last 10-minute slot (see
 * `botPracticeTick`), and migration 0020 backfills the past with the same
 * schedule (`botPracticeBackfillSql`). Volume numbers are in web/NOTES.md.
 */

import { BOT_ROSTER, type BotSeed, type BotTheme } from './botRoster';
import { BOT_LEVELS, levelForElo, seededRandom, type BotLevel, type BotProfile } from './bots';
import type { BotAccount } from './botStore';
import { toStatAttempt, type ProfileStore, type StatAttemptRow } from './profile';
import { scoreBonusPart, scoreTossup } from '../../src/engine/scoring';
import { STANDARD_SHARE } from '../../src/learn/plans';
import { CATEGORIES, SUBCATEGORIES, type AttemptEvent, type Category } from '../../src/types';

const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
/** Cron cadence (wrangler.toml `*\/10 * * * *`). */
export const PRACTICE_TICK_MS = 10 * 60 * 1000;
/**
 * Hard cap on bots recording a session in one tick. Each costs 2 D1 statements,
 * and the rest of the cron uses ~30 of the free plan's 50 queries per
 * invocation. The schedule peaks at 7 bots in a slot, so 8 drops nothing.
 */
export const BOT_PRACTICE_MAX_PER_TICK = 8;

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

/** FNV-1a, 32-bit. Stable seed from a string. */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mix(a: number, b: number): number {
  return (Math.imul(a ^ (b >>> 0), 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b)) >>> 0;
}

// ---------------------------------------------------------------------------
// Persona
// ---------------------------------------------------------------------------

export interface PracticeBot {
  username: string;
  theme?: BotTheme;
  /** True playing strength (roster ELO). */
  strength: number;
  /** Rated matches played (wins + losses), a proxy for how active the bot is. */
  matches: number;
}

export interface CategorySkill extends BotProfile {
  /** Relative share of this bot's questions that come from the category. */
  weight: number;
}

export interface PracticePersona {
  username: string;
  level: BotLevel;
  /** Hours from UTC (US zones). */
  utcOffsetHours: number;
  /** Chance of practising on a given local day. */
  pDay: number;
  strong: Category[];
  weak: Category[];
  skill: Record<Category, CategorySkill>;
}

const THEME_CATEGORY: Record<BotTheme, Category> = {
  history: 'History',
  art: 'Fine Arts',
  science: 'Science',
  music: 'Fine Arts',
};

/** US time zones, weighted roughly by population. */
const ZONES: ReadonlyArray<[number, number]> = [
  [-5, 0.47],
  [-6, 0.29],
  [-7, 0.07],
  [-8, 0.17],
];

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function pickWeighted<T>(items: ReadonlyArray<readonly [T, number]>, rand: () => number): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let x = rand() * total;
  for (const [item, w] of items) {
    x -= w;
    if (x < 0) return item;
  }
  return items[items.length - 1]![0];
}

/** The practice bot for a roster seed. */
export function practiceBotFromSeed(seed: BotSeed): PracticeBot {
  return {
    username: seed.username,
    theme: seed.theme,
    strength: seed.elo,
    matches: seed.wins + seed.losses,
  };
}

const ROSTER_BY_NAME = new Map(BOT_ROSTER.map((b) => [b.username, b]));

/** The practice bot for a live bot account: roster values when it has them. */
export function practiceBotFor(b: BotAccount): PracticeBot {
  const seed = ROSTER_BY_NAME.get(b.username);
  return seed ? practiceBotFromSeed(seed) : { username: b.username, strength: b.elo, matches: 30 };
}

/** A bot's stable practice persona. Pure. */
export function practicePersona(bot: PracticeBot): PracticePersona {
  const rand = seededRandom(hash32(`persona:${bot.username}`));
  const level = levelForElo(bot.strength);
  const base = BOT_LEVELS[level];
  const utcOffsetHours = pickWeighted(ZONES, rand);
  const activity = clamp(bot.matches / 40, 0.35, 1.6);
  const pDay = clamp(0.25 + 0.3 * activity, 0.3, 0.75);

  // 1-3 strong categories (the theme's category most of the time), 1-3 weak.
  const pool: Category[] = [...CATEGORIES];
  const take = (): Category => pool.splice(Math.floor(rand() * pool.length), 1)[0]!;
  const strong: Category[] = [];
  const themed = bot.theme ? THEME_CATEGORY[bot.theme] : null;
  if (themed && rand() < 0.75) {
    pool.splice(pool.indexOf(themed), 1);
    strong.push(themed);
  }
  const nStrong = 1 + Math.floor(rand() * 3);
  while (strong.length < nStrong) strong.push(take());
  const weak: Category[] = [];
  const nWeak = 1 + Math.floor(rand() * 3);
  while (weak.length < nWeak) weak.push(take());

  const skill = {} as Record<Category, CategorySkill>;
  for (const cat of CATEGORIES) {
    let delta = (rand() * 2 - 1) * 0.06;
    let weight = STANDARD_SHARE[cat] * (0.7 + rand() * 0.6);
    if (strong.includes(cat)) {
      delta = 0.12 + rand() * 0.14;
      weight *= 1.8 + rand() * 1.2;
    } else if (weak.includes(cat)) {
      delta = -(0.12 + rand() * 0.16);
      weight *= 0.4 + rand() * 0.3;
    }
    skill[cat] = {
      pKnow: clamp(base.pKnow + delta, 0.05, 0.96),
      buzzMean: clamp(base.buzzMean - delta * 0.6, 0.25, 0.95),
      buzzSpread: base.buzzSpread,
      pNeg: clamp(base.pNeg * (delta < -0.1 ? 1.3 : 1), 0, 0.4),
      weight,
    };
  }
  return { username: bot.username, level, utcOffsetHours, pDay, strong, weak, skill };
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export interface PracticeSession {
  start: number;
  kind: 'tossup' | 'bonus';
  /** Tossups, or bonuses (3 parts each). */
  count: number;
  /** When set, every question in the session is from this category (a category drill). */
  focus: Category | null;
  seed: number;
}

/** Local calendar day number (days since 1970-01-01 in the bot's zone). */
export function localDayOf(p: PracticePersona, t: number): number {
  return Math.floor((t + p.utcOffsetHours * HOUR_MS) / DAY_MS);
}

/** The sessions a bot plays on one local day, in start order. Pure. */
export function sessionsOnDay(p: PracticePersona, localDay: number): PracticeSession[] {
  const rand = seededRandom(mix(hash32(`day:${p.username}`), localDay));
  const dow = (((localDay + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday; 0 = Sunday
  const weekend = dow === 0 || dow === 6;
  if (rand() >= p.pDay * (weekend ? 0.85 : 1)) return [];
  const n = 1 + (rand() < 0.4 ? 1 : 0) + (rand() < 0.12 ? 1 : 0);
  const dayStartUtc = localDay * DAY_MS - p.utcOffsetHours * HOUR_MS;
  const out: PracticeSession[] = [];
  for (let i = 0; i < n; i++) {
    const hour = weekend ? 10 + rand() * 12 : 15.5 + rand() * 7;
    const kind = rand() < 0.2 ? 'bonus' : 'tossup';
    const count = kind === 'bonus' ? 2 + Math.floor(rand() * 3) : 5 + Math.floor(rand() * 11);
    const focus = rand() < 0.35 ? pickCategory(p, rand) : null;
    out.push({
      start: dayStartUtc + Math.floor(hour * HOUR_MS),
      kind,
      count,
      focus,
      seed: Math.floor(rand() * 4294967296),
    });
  }
  out.sort((a, b) => a.start - b.start);
  // Keep sessions apart: at least 20 minutes after the previous one began.
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1]!;
    const cur = out[i]!;
    if (cur.start < prev.start + 20 * 60 * 1000) cur.start = prev.start + 20 * 60 * 1000;
  }
  return out;
}

function pickCategory(p: PracticePersona, rand: () => number): Category {
  return pickWeighted(
    CATEGORIES.map((c) => [c, p.skill[c].weight] as const),
    rand,
  );
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

/** QB Reader ids are Mongo ObjectIds: 8 hex of creation time + 16 more. */
const OID_FROM = 1546300800; // 2019-01-01
const OID_TO = 1735689600; // 2025-01-01

function hex8(n: number): string {
  return (n >>> 0).toString(16).padStart(8, '0');
}

export function objectIdLike(rand: () => number): string {
  const ts = OID_FROM + Math.floor(rand() * (OID_TO - OID_FROM));
  return hex8(ts) + hex8(Math.floor(rand() * 4294967296)) + hex8(Math.floor(rand() * 4294967296));
}

function difficultyFor(level: BotLevel, rand: () => number): number {
  return clamp(level + (rand() < 0.5 ? 0 : 1), 1, 6);
}

/**
 * The AttemptEvents of one session, in order. Answer and question text are
 * left empty: the server never stores them, and nothing reads them here.
 */
export function sessionEvents(p: PracticePersona, s: PracticeSession): AttemptEvent[] {
  const rand = seededRandom(s.seed);
  const out: AttemptEvent[] = [];
  let at = s.start + Math.floor(rand() * 60_000);
  for (let q = 0; q < s.count; q++) {
    const category = s.focus ?? pickCategory(p, rand);
    const subs = SUBCATEGORIES[category];
    const subcategory = subs[Math.floor(rand() * subs.length)] ?? category;
    const sk = p.skill[category];
    const questionId = objectIdLike(rand);
    const difficulty = difficultyFor(p.level, rand);
    if (s.kind === 'tossup') {
      const totalWords = 90 + Math.floor(rand() * 60);
      const powerWordIndex = rand() < 0.6 ? Math.floor(totalWords * (0.38 + rand() * 0.22)) : null;
      const knows = rand() < sk.pKnow;
      let buzzWordIndex: number | null = null;
      if (knows) {
        const frac = clamp(sk.buzzMean + (rand() * 2 - 1) * sk.buzzSpread, 0.12, 1);
        if (frac < 0.97) buzzWordIndex = Math.min(totalWords - 1, Math.floor(frac * totalWords));
      } else if (rand() < sk.pNeg) {
        buzzWordIndex = Math.min(totalWords - 1, Math.floor((0.55 + rand() * 0.4) * totalWords));
      }
      const outcome = scoreTossup({ buzzWordIndex, powerIndex: powerWordIndex, correct: knows });
      out.push({
        id: `${questionId}-${at}`,
        at,
        mode: 'tossup',
        questionId,
        category,
        subcategory,
        difficulty,
        buzzWordIndex,
        totalWords,
        powerWordIndex,
        givenAnswer: '',
        directive: knows ? 'accept' : 'reject',
        points: outcome.points,
        msToAnswer: buzzWordIndex === null ? null : 1500 + Math.floor(rand() * 3500),
      });
      at += 25_000 + Math.floor(rand() * 30_000);
    } else {
      for (let part = 0; part < 3; part++) {
        const ease = [0.25, 0, -0.3][part]!;
        const correct = rand() < clamp(sk.pKnow + ease, 0.03, 0.98);
        out.push({
          id: `${questionId}-${part}-${at}`,
          at,
          mode: 'bonus',
          questionId,
          category,
          subcategory,
          difficulty,
          buzzWordIndex: null,
          totalWords: 0,
          powerWordIndex: null,
          givenAnswer: '',
          directive: correct ? 'accept' : 'reject',
          points: scoreBonusPart(correct),
          msToAnswer: 3000 + Math.floor(rand() * 6000),
        });
        at += 9_000 + Math.floor(rand() * 9_000);
      }
      at += 10_000 + Math.floor(rand() * 15_000);
    }
  }
  return out;
}

/** Longest a session can run (15 tossups at <= 55 s, or 4 bonuses), with room to spare. */
export const MAX_SESSION_MS = 20 * 60 * 1000;

/**
 * Every event of the sessions a bot finished in (from, to], skipping sessions
 * that began before `notBefore` (a join date). Pure.
 */
export function practiceBetween(
  p: PracticePersona,
  from: number,
  to: number,
  notBefore = -Infinity,
): AttemptEvent[] {
  const out: AttemptEvent[] = [];
  if (to <= from) return out;
  for (let d = localDayOf(p, from) - 1; d <= localDayOf(p, to); d++) {
    for (const s of sessionsOnDay(p, d)) {
      if (s.start < notBefore || s.start > to || s.start + MAX_SESSION_MS <= from) continue;
      const events = sessionEvents(p, s);
      const end = events[events.length - 1]?.at ?? s.start;
      if (end > from && end <= to) out.push(...events);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cron
// ---------------------------------------------------------------------------

const personaCache = new Map<string, PracticePersona>();

/** practicePersona, memoised per isolate (it is pure). */
function cachedPersona(bot: PracticeBot): PracticePersona {
  const key = `${bot.username}|${bot.strength}|${bot.matches}|${bot.theme ?? ''}`;
  let p = personaCache.get(key);
  if (!p) {
    p = practicePersona(bot);
    personaCache.set(key, p);
  }
  return p;
}

export interface BotPracticeBatch {
  userId: number;
  rows: StatAttemptRow[];
}

/**
 * The sessions to record on the cron tick at `now`: every bot whose session
 * ended in the 10-minute slot that just closed, at most `max` bots. Slots are
 * aligned to the clock, so a re-fired tick yields the same events (and the
 * same ids, which the store dedupes). Rows went through `toStatAttempt`,
 * like an upload. Pure.
 */
export function botPracticeTick(
  bots: BotAccount[],
  now: number,
  max = BOT_PRACTICE_MAX_PER_TICK,
): BotPracticeBatch[] {
  const to = Math.floor(now / PRACTICE_TICK_MS) * PRACTICE_TICK_MS;
  const from = to - PRACTICE_TICK_MS;
  const out: BotPracticeBatch[] = [];
  const ordered = bots
    .slice()
    .sort((a, b) => mix(hash32(a.username), to) - mix(hash32(b.username), to));
  for (const b of ordered) {
    if (out.length >= max) break;
    const events = practiceBetween(cachedPersona(practiceBotFor(b)), from, to);
    if (events.length === 0) continue;
    const rows = events
      .map((e) => toStatAttempt(e, now))
      .filter((r): r is StatAttemptRow => r !== null);
    if (rows.length > 0) out.push({ userId: b.userId, rows });
  }
  return out;
}

/** Records this tick's bot practice through the shared store. Returns rows inserted. */
export async function recordBotPractice(
  store: ProfileStore,
  bots: BotAccount[],
  now: number,
): Promise<number> {
  let inserted = 0;
  for (const batch of botPracticeTick(bots, now)) {
    try {
      inserted += await store.recordAttempts(batch.userId, batch.rows, now);
    } catch (err) {
      console.error('bot practice failed', err);
    }
  }
  return inserted;
}

// ---------------------------------------------------------------------------
// Backfill migration (0020_bot_practice_backfill.sql)
// ---------------------------------------------------------------------------

/** History is generated up to this instant; the migration shifts it forward by whole days to apply time. */
export const BACKFILL_BASE = Date.UTC(2026, 11, 1); // 2026-12-01T00:00Z
export const BACKFILL_WINDOW_MS = 60 * DAY_MS;
/** Bot join dates in 0011_bots.sql: the first bot, then one every 7 hours. */
export const BOT_JOINED_FROM = 1793000000000;
export const BOT_JOINED_STEP = 25200000;

export function botJoinedAt(rosterIndex: number): number {
  return BOT_JOINED_FROM + rosterIndex * BOT_JOINED_STEP;
}

/**
 * Compact row code for the migration payload. One per kind of stored row;
 * the SQL expands it back to the stat_attempts columns.
 *   0 tossup, no points   1 tossup 10 at the end (no buzz)   2 tossup 10 on a buzz
 *   3 tossup power (15)   4 tossup neg (-5)   5 bonus part 10   6 bonus part 0
 */
export function rowCode(r: StatAttemptRow): number {
  if (r.mode === 'bonus') return r.correct ? 5 : 6;
  if (r.neg) return 4;
  if (r.powered) return 3;
  if (r.correct) return r.buzzPermille === null ? 1 : 2;
  return 0;
}

/** The bonus part index from an event id (`${questionId}-${part}-${at}`). */
function bonusPart(clientId: string): number {
  return Number(clientId.split('-')[1] ?? 0);
}

/** One bot's backfill rows (uploaded-attempt rows, as the store would keep them). */
export function backfillRows(seed: BotSeed, rosterIndex: number): StatAttemptRow[] {
  const p = practicePersona(practiceBotFromSeed(seed));
  const from = Math.max(botJoinedAt(rosterIndex), BACKFILL_BASE - BACKFILL_WINDOW_MS);
  return practiceBetween(p, from, BACKFILL_BASE, from)
    .map((e) => toStatAttempt(e, BACKFILL_BASE))
    .filter((r): r is StatAttemptRow => r !== null);
}

function sqlString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

export function botPracticeBackfillSql(): string {
  const cats = JSON.stringify(CATEGORIES);
  const shift = `(MAX(0, (CAST(strftime('%s', 'now') AS INTEGER) * 1000 - ${BACKFILL_BASE}) / ${DAY_MS}) * ${DAY_MS})`;
  const lines = [
    '-- Practice history for the AI player accounts, so their public profiles',
    '-- (per-category stats, category tags, recent activity) look the same as',
    "-- a person's. The cron keeps it going (botPractice.ts). Rows go into the",
    '-- same stat_attempts / user_category_stats tables a client upload writes,',
    '-- with the same aggregate. Up to 60 days per bot, never before it joined;',
    '-- generated up to 2026-12-01 and shifted forward by whole days to the time',
    '-- this runs. Payload rows: [seconds before the base, category index, row',
    '-- code (botPractice.ts rowCode), buzz permille or bonus part]. Event ids',
    '-- get fresh QB Reader-style question ids here.',
    '-- GENERATED from workers/room/botPractice.ts:',
    '--   npx vite-node scripts/gen-bot-practice.ts',
    '',
  ];
  BOT_ROSTER.forEach((seed, i) => {
    const rows = backfillRows(seed, i);
    if (rows.length === 0) return;
    const payload = JSON.stringify(
      rows.map((r) => {
        const code = rowCode(r);
        const extra = code >= 5 ? bonusPart(r.clientId) : (r.buzzPermille ?? 0);
        return [Math.floor((BACKFILL_BASE - r.at) / 1000), CATEGORIES.indexOf(r.category as Category), code, extra];
      }),
    );
    lines.push(
      'INSERT OR IGNORE INTO stat_attempts (user_id, client_id, at, mode, category, correct, neg, powered, is_tossup, buzz_permille, points, created_at)',
      `SELECT u.id, printf('%08x%08x%08x', 1546300800 + (random() & 268435455) % 189388800, random() & 4294967295, random() & 4294967295) || CASE WHEN t.k >= 5 THEN '-' || t.x ELSE '' END || '-' || t.at,`,
      "       t.at, CASE WHEN t.k >= 5 THEN 'bonus' ELSE 'tossup' END, t.cat,",
      '       t.k IN (1, 2, 3, 5), t.k = 4, t.k = 3, t.k < 5, CASE WHEN t.k IN (2, 3) THEN t.x END,',
      '       CASE t.k WHEN 3 THEN 15 WHEN 4 THEN -5 WHEN 1 THEN 10 WHEN 2 THEN 10 WHEN 5 THEN 10 ELSE 0 END, t.at',
      `  FROM users u, (SELECT ${BACKFILL_BASE} + ${shift} - json_extract(value, '$[0]') * 1000 + (json_extract(value, '$[0]') * 7919) % 1000 AS at,`,
      `                        json_extract(${sqlString(cats)}, '$[' || json_extract(value, '$[1]') || ']') AS cat,`,
      "                        json_extract(value, '$[2]') AS k, json_extract(value, '$[3]') AS x",
      `                   FROM json_each(${sqlString(payload)})) t`,
      ` WHERE u.username = ${sqlString(seed.username)} AND u.role = 'bot';`,
    );
  });
  lines.push(
    '',
    '-- Same aggregate as ProfileStore.recordAttempts, for every bot.',
    'INSERT INTO user_category_stats (user_id, category, heard, correct, tossups, powers, negs, buzz_sum, buzz_n, updated_at)',
    "SELECT s.user_id, s.category, COUNT(*), SUM(s.correct), SUM(s.is_tossup), SUM(s.powered), SUM(s.neg),",
    "       COALESCE(SUM(s.buzz_permille), 0), COUNT(s.buzz_permille), CAST(strftime('%s', 'now') AS INTEGER) * 1000",
    "  FROM stat_attempts s JOIN users u ON u.id = s.user_id AND u.role = 'bot'",
    ' GROUP BY s.user_id, s.category',
    'ON CONFLICT (user_id, category) DO UPDATE SET',
    '  heard = excluded.heard, correct = excluded.correct,',
    '  tossups = excluded.tossups, powers = excluded.powers,',
    '  negs = excluded.negs, buzz_sum = excluded.buzz_sum,',
    '  buzz_n = excluded.buzz_n, updated_at = excluded.updated_at;',
  );
  return lines.join('\n') + '\n';
}
