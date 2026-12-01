/**
 * Background bot activity: every cron tick (see wrangler.toml `[triggers]`
 * and index.ts `scheduled`), 20 bots play simulated rated matches
 * against bots near their rating, so the leaderboard keeps moving between
 * real games.
 *
 * Outcomes are drawn from each bot's *true* strength (its seeded ELO in
 * botRoster.ts), not its current rating. That way ratings wander around
 * their true values instead of random-walking off to the extremes: a bot
 * that got lucky and climbed starts losing more until it settles back.
 */

import { BOT_ROSTER } from './botRoster';
import type { BotAccount } from './botStore';

/** 10 matches = 20 distinct bots whose ELO moves on every 10-minute tick. */
export const BOT_MATCHES_PER_TICK = 10;
/** Opponents are drawn from this many bots nearest in current rating. */
const NEIGHBOURHOOD = 10;

const TRUE_ELO = new Map(BOT_ROSTER.map((b) => [b.username, b.elo]));

/** A bot's true playing strength: its seeded ELO, else its current one. */
export function trueStrength(b: BotAccount): number {
  return TRUE_ELO.get(b.username) ?? b.elo;
}

export function expected(a: number, b: number): number {
  return 1 / (1 + Math.pow(10, (b - a) / 400));
}

export interface SimulatedResult {
  winnerId: number;
  loserId: number;
}

/** Pick and decide `count` bot-vs-bot matches. Pure; randomness passed in. */
export function simulateBotMatches(
  bots: BotAccount[],
  rand: () => number,
  count = BOT_MATCHES_PER_TICK,
): SimulatedResult[] {
  if (bots.length < 2) return [];
  const out: SimulatedResult[] = [];
  const used = new Set<number>();
  for (let i = 0; i < count; i++) {
    const free = bots.filter((b) => !used.has(b.userId));
    if (free.length < 2) break;
    const a = free[Math.floor(rand() * free.length)] as BotAccount;
    const near = free
      .filter((b) => b.userId !== a.userId)
      .sort((x, y) => Math.abs(x.elo - a.elo) - Math.abs(y.elo - a.elo))
      .slice(0, NEIGHBOURHOOD);
    const b = near[Math.floor(rand() * near.length)] as BotAccount;
    used.add(a.userId);
    used.add(b.userId);
    const strengthA = TRUE_ELO.get(a.username) ?? a.elo;
    const strengthB = TRUE_ELO.get(b.username) ?? b.elo;
    const aWins = rand() < expected(strengthA, strengthB);
    out.push(
      aWins ? { winnerId: a.userId, loserId: b.userId } : { winnerId: b.userId, loserId: a.userId },
    );
  }
  return out;
}
