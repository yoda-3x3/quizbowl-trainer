/**
 * Bots in tournaments.
 *
 * - `POST /api/tournaments/:id/bracket/bots` {count}: the TD fills an open
 *   tournament with bot entrants (solo players near the field's ELO) before
 *   seeding, so a bracket can run with only a few humans.
 * - `POST /api/tournaments/gauntlet`: one player's solo bracket against 7
 *   bots, seeded so each round's opponent is stronger than the last.
 *
 * Bot entrants are ordinary solo entrants (`u:<botUserId>`). A human-vs-bot
 * match is played in a match room like any other (the Room DO seats the
 * bot, see bots.ts). A bot-vs-bot match never needs a room: it is decided
 * on the spot by `playBotOnlyMatches` from the bots' strengths, and rated
 * like any other solo match.
 */

import { requireUser, type AuthStore, type RequestContext } from './auth';
import {
  canManage,
  readBody,
  recordBracketMatchResult,
  seedBracket,
  type BracketStore,
} from './brackets';
import { expected, trueStrength } from './botActivity';
import type { BotAccount, BotStore } from './botStore';
import { ratingOrDefault, type RatingStore } from './ratings';
import type { TournamentStore } from './tournaments';

export const GAUNTLET_BOTS = 7;
/** ELO offsets from the player for the gauntlet's bots, weakest first. */
const GAUNTLET_OFFSETS = [-350, -250, -150, -50, 50, 150, 300];
export const GAUNTLET_TOSSUPS = 10;
export const MAX_BOTS_PER_ADD = 31;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function soloId(key: string | null): number | null {
  const m = key ? /^u:(\d+)$/.exec(key) : null;
  return m && m[1] !== undefined ? Number(m[1]) : null;
}

/**
 * Decide every 'ready' match whose entrants are both bots, repeatedly, so a
 * bracket advances through bot-only matches until a human is up next.
 */
export async function playBotOnlyMatches(
  bStore: BracketStore,
  ratingStore: RatingStore,
  botStore: BotStore,
  tournamentId: number,
  now: number,
  rand: () => number = Math.random,
): Promise<number> {
  let played = 0;
  // A bracket of n entrants has n-1 matches; this bound just guards a loop.
  for (let guard = 0; guard < 128; guard++) {
    const matches = await bStore.listMatches(tournamentId);
    const ids = new Set<number>();
    for (const m of matches) {
      if (m.state !== 'ready') continue;
      const a = soloId(m.entrantAKey);
      const b = soloId(m.entrantBKey);
      if (a !== null && b !== null) {
        ids.add(a);
        ids.add(b);
      }
    }
    if (ids.size === 0) return played;
    const bots = new Map((await botStore.findBots([...ids])).map((b) => [b.userId, b]));
    const next = matches.find((m) => {
      if (m.state !== 'ready') return false;
      const a = soloId(m.entrantAKey);
      const b = soloId(m.entrantBKey);
      return a !== null && b !== null && bots.has(a) && bots.has(b);
    });
    if (!next || !next.entrantAKey || !next.entrantBKey) return played;
    const a = bots.get(soloId(next.entrantAKey) as number) as BotAccount;
    const b = bots.get(soloId(next.entrantBKey) as number) as BotAccount;
    const aWins = rand() < expected(trueStrength(a), trueStrength(b));
    const result = await recordBracketMatchResult(
      bStore,
      ratingStore,
      tournamentId,
      next.id,
      aWins ? next.entrantAKey : next.entrantBKey,
      now,
    );
    if (!result.ok) return played;
    played++;
    // Manual-advance brackets park results for the TD; stop there.
    if (result.match.state !== 'finished') return played;
  }
  return played;
}

/** Bots not already in `taken`, closest to each target ELO in turn. */
export function pickBotsForTargets(
  bots: BotAccount[],
  targets: number[],
  taken: Set<number>,
): BotAccount[] {
  const used = new Set(taken);
  const out: BotAccount[] = [];
  for (const t of targets) {
    const best = bots
      .filter((b) => !used.has(b.userId))
      .sort((x, y) => Math.abs(x.elo - t) - Math.abs(y.elo - t))[0];
    if (!best) break;
    used.add(best.userId);
    out.push(best);
  }
  return out;
}

async function handleAddBots(
  request: Request,
  authStore: AuthStore,
  tStore: TournamentStore,
  bStore: BracketStore,
  ratingStore: RatingStore,
  botStore: BotStore,
  ctx: RequestContext,
  tournamentId: number,
): Promise<Response> {
  const t = await tStore.findTournament(tournamentId);
  if (!t) return json({ error: 'not found' }, 404);
  const auth = await canManage(authStore, request, ctx, t.createdBy);
  if (!auth.ok) return auth.response;
  if (t.state !== 'open') return json({ error: 'bots can only join an open tournament' }, 400);
  if (await bStore.getConfig(tournamentId)) {
    return json({ error: 'the bracket is already seeded' }, 400);
  }

  const body = (await readBody<{ count?: unknown }>(request)) ?? {};
  const count = Number(body.count ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > MAX_BOTS_PER_ADD) {
    return json({ error: `count must be an integer from 1 to ${MAX_BOTS_PER_ADD}` }, 400);
  }

  const players = await tStore.listPlayers(tournamentId);
  const taken = new Set(players.map((p) => p.userId));
  const elos = await Promise.all(
    players.map(async (p) => (await ratingOrDefault(ratingStore, p.userId, ctx.now)).elo),
  );
  const centre = elos.length > 0 ? elos.reduce((a, b) => a + b, 0) / elos.length : 600;
  // Spread around the field so the bracket has some range.
  const targets = Array.from({ length: count }, (_, i) =>
    centre + (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 120,
  );
  const picked = pickBotsForTargets(await botStore.listBots(), targets, taken);
  for (const [i, b] of picked.entries()) {
    await tStore.addPlayer({ tournamentId, userId: b.userId, team: '', joinedAt: ctx.now + i });
  }
  return json({ added: picked.map((b) => ({ user_id: b.userId, username: b.username, elo: b.elo })) });
}

async function handleGauntlet(
  request: Request,
  authStore: AuthStore,
  tStore: TournamentStore,
  bStore: BracketStore,
  ratingStore: RatingStore,
  botStore: BotStore,
  ctx: RequestContext,
): Promise<Response> {
  const me = await requireUser(request, authStore, ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);

  const myElo = (await ratingOrDefault(ratingStore, me.id, ctx.now)).elo;
  const bots = pickBotsForTargets(
    await botStore.listBots(),
    GAUNTLET_OFFSETS.map((o) => myElo + o),
    new Set([me.id]),
  );
  if (bots.length < GAUNTLET_BOTS) return json({ error: 'not enough bots available' }, 503);

  const id = await tStore.createTournament({
    name: `${me.username}'s Gauntlet`.slice(0, 60),
    format: 'tossups',
    nTossups: GAUNTLET_TOSSUPS,
    nBonuses: 0,
    createdBy: me.id,
    createdAt: ctx.now,
    startedAt: null,
    finishedAt: null,
    state: 'open',
  });
  await tStore.addPlayer({ tournamentId: id, userId: me.id, team: '', joinedAt: ctx.now });
  for (const [i, b] of bots.entries()) {
    await tStore.addPlayer({ tournamentId: id, userId: b.userId, team: '', joinedAt: ctx.now + i + 1 });
  }

  // The player is seed 1 and the bots follow strongest-first, so standard
  // seeding has the player meet the weakest bot first and climb from there.
  const manualOrder = [`u:${me.id}`, ...[...bots].reverse().map((b) => `u:${b.userId}`)];
  const seeded = await seedBracket(
    authStore,
    tStore,
    bStore,
    ratingStore,
    id,
    {
      seedingMode: 'manual',
      advanceMode: 'auto',
      eloMin: null,
      eloMax: null,
      regulationTossups: GAUNTLET_TOSSUPS,
      manualOrder,
    },
    ctx.now,
    botStore,
  );
  if (!seeded.ok) return json({ error: seeded.error }, 500);
  return json({ tournament_id: id, bracket: seeded.bracket });
}

/** Claims the bot routes; null for anything else. */
export async function handleBotBracketRoutes(
  request: Request,
  authStore: AuthStore,
  tStore: TournamentStore,
  bStore: BracketStore,
  ratingStore: RatingStore,
  botStore: BotStore,
  ctx: RequestContext,
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path === '/api/tournaments/gauntlet') {
    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    return handleGauntlet(request, authStore, tStore, bStore, ratingStore, botStore, ctx);
  }
  const m = /^\/api\/tournaments\/(\d+)\/bracket\/bots$/.exec(path);
  if (m && m[1] !== undefined) {
    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    return handleAddBots(request, authStore, tStore, bStore, ratingStore, botStore, ctx, Number(m[1]));
  }
  return null;
}
