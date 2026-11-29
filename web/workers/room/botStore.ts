/**
 * D1 access for bot accounts (role = 'bot', seeded by 0011_bots.sql).
 * Production is `d1BotStore()`; tests pass an in-memory shim.
 */

import { ELO_START } from './ratings';

export interface BotAccount {
  userId: number;
  username: string;
  elo: number;
}

export interface BotStore {
  /** The subset of `userIds` that are bots, with their current ELO. */
  findBots(userIds: number[]): Promise<BotAccount[]>;
  /** Every bot account (for the activity cron and opponent picking). */
  listBots(): Promise<BotAccount[]>;
  /** The user's ELO (ELO_START when unrated). */
  eloOf(userId: number): Promise<number>;
  /** Bot user ids currently sitting in an unfinished Quick Play match. */
  busyBotIds(): Promise<Set<number>>;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function rowToBot(r: Record<string, unknown>): BotAccount {
  return { userId: num(r.id), username: String(r.username ?? ''), elo: num(r.elo) || ELO_START };
}

export function d1BotStore(db: D1Database): BotStore {
  return {
    async findBots(userIds) {
      const ids = userIds.filter((id) => Number.isSafeInteger(id) && id > 0);
      if (ids.length === 0) return [];
      const res = await db
        .prepare(
          `SELECT u.id, u.username, COALESCE(r.elo, ${ELO_START}) AS elo
             FROM users u LEFT JOIN player_ratings r ON r.user_id = u.id
            WHERE u.role = 'bot' AND u.id IN (${ids.map(() => '?').join(',')})`,
        )
        .bind(...ids)
        .all<Record<string, unknown>>();
      return (res.results ?? []).map(rowToBot);
    },

    async listBots() {
      const res = await db
        .prepare(
          `SELECT u.id, u.username, COALESCE(r.elo, ${ELO_START}) AS elo
             FROM users u LEFT JOIN player_ratings r ON r.user_id = u.id
            WHERE u.role = 'bot' AND u.banned_at IS NULL`,
        )
        .all<Record<string, unknown>>();
      return (res.results ?? []).map(rowToBot);
    },

    async eloOf(userId) {
      const row = await db
        .prepare('SELECT elo FROM player_ratings WHERE user_id = ?')
        .bind(userId)
        .first<{ elo: number }>();
      return row ? num(row.elo) : ELO_START;
    },

    async busyBotIds() {
      const res = await db
        .prepare(
          `SELECT m.entrant_b_user_id AS id FROM quickplay_matches m
             JOIN users u ON u.id = m.entrant_b_user_id
            WHERE m.state != 'finished' AND u.role = 'bot'`,
        )
        .all<{ id: number }>();
      return new Set((res.results ?? []).map((r) => num(r.id)));
    },
  };
}

/**
 * Pick an opponent for a player at `elo`: one of the few closest free bots,
 * at random, so the same player doesn't always meet the same bot.
 */
export function pickBotNear(
  bots: BotAccount[],
  elo: number,
  busy: Set<number>,
  rand: () => number = Math.random,
  pool = 6,
): BotAccount | null {
  const free = bots.filter((b) => !busy.has(b.userId));
  const candidates = (free.length > 0 ? free : bots)
    .slice()
    .sort((x, y) => Math.abs(x.elo - elo) - Math.abs(y.elo - elo))
    .slice(0, pool);
  if (candidates.length === 0) return null;
  return candidates[Math.floor(rand() * candidates.length)] ?? candidates[0] ?? null;
}

// ---------------------------------------------------------------------------
// Ceiling: bots always rank below the top human
// ---------------------------------------------------------------------------

/** How far under the top human the strongest bot sits. */
export const BOT_CEILING_MARGIN = 5;
/** Lowest ELO a rescaled bot can be pushed to (ratings.ts's ELO_FLOOR). */
const BOT_FLOOR = 100;

/**
 * If any bot has reached `topHumanElo`, rescale the whole bot field so the
 * strongest bot sits BOT_CEILING_MARGIN below the top human. Rescaling, not
 * clamping, so the bots keep their order and spread rather than piling up
 * at one number. Returns only the rows that change. Pure.
 */
export function botCeilingPlan(
  bots: ReadonlyArray<{ userId: number; elo: number }>,
  topHumanElo: number | null,
): Array<{ userId: number; elo: number }> {
  if (topHumanElo === null || bots.length === 0) return [];
  const elos = bots.map((b) => b.elo);
  const hi = Math.max(...elos);
  if (hi < topHumanElo) return [];
  const lo = Math.min(...elos);
  const cap = Math.max(BOT_FLOOR, topHumanElo - BOT_CEILING_MARGIN);
  const bottom = Math.max(BOT_FLOOR, Math.min(lo, cap - 100));
  const span = hi - lo;
  const out: Array<{ userId: number; elo: number }> = [];
  for (const b of bots) {
    const scaled = span === 0 ? cap : bottom + ((b.elo - lo) * (cap - bottom)) / span;
    const elo = Math.min(cap, Math.max(BOT_FLOOR, Math.round(scaled)));
    if (elo !== b.elo) out.push({ userId: b.userId, elo });
  }
  return out;
}

/**
 * Applies `botCeilingPlan` against D1. Cheap when nothing is wrong (two
 * aggregate reads); called before anything that shows ratings, after match
 * results and from the cron, so a bot never outranks every human (and so
 * never holds the God rank).
 */
export async function ensureBotCeiling(db: D1Database): Promise<number> {
  const top = await db
    .prepare(
      `SELECT MAX(COALESCE(r.elo, ${ELO_START})) AS top
         FROM users u LEFT JOIN player_ratings r ON r.user_id = u.id
        WHERE u.role != 'bot' AND u.banned_at IS NULL`,
    )
    .first<{ top: number | null }>();
  const topHuman = top?.top == null ? null : num(top.top);
  if (topHuman === null) return 0;
  const maxBot = await db
    .prepare(
      `SELECT MAX(r.elo) AS hi FROM player_ratings r JOIN users u ON u.id = r.user_id
        WHERE u.role = 'bot'`,
    )
    .first<{ hi: number | null }>();
  if (maxBot?.hi == null || num(maxBot.hi) < topHuman) return 0;
  const res = await db
    .prepare(
      `SELECT r.user_id AS id, r.elo FROM player_ratings r JOIN users u ON u.id = r.user_id
        WHERE u.role = 'bot'`,
    )
    .all<{ id: number; elo: number }>();
  const plan = botCeilingPlan(
    (res.results ?? []).map((r) => ({ userId: num(r.id), elo: num(r.elo) })),
    topHuman,
  );
  if (plan.length === 0) return 0;
  await db.batch(
    plan.map((p) =>
      db.prepare('UPDATE player_ratings SET elo = ? WHERE user_id = ?').bind(p.elo, p.userId),
    ),
  );
  return plan.length;
}
