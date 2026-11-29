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
