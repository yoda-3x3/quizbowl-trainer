/**
 * Friend challenges (contract and comparison in challengeCore.ts).
 *
 * Routes (dispatched from index.ts; all signed-in only):
 *   GET  /api/challenges                 -> { challenges: ChallengeSummary[], yourTurn }
 *   POST /api/challenges {toUserId, tossups, results} -> { challenge } (send a set you played)
 *   GET  /api/challenges/:id             -> { challenge: ChallengeDetail } (participants only)
 *   POST /api/challenges/:id/results {results} -> { challenge } (the recipient, once)
 *   POST /api/challenges/:id/hide        -> { ok: true } (clears it from your own list)
 *
 * Friends only, through the existing friendships table: accepted rows only.
 * Sending needs the current Terms (same gate and refusal as chat). Nothing
 * here reads users.role, so a challenge reads the same whoever receives it;
 * bots never accept friendships, so in practice they can't be challenged, and
 * a recipient who never plays looks the same whoever they are.
 */

import { requireUser, type AuthStore, type RequestContext } from './auth';
import {
  CHALLENGE_DAILY_LIMIT,
  CHALLENGE_FRIENDS_ONLY_ERROR,
  CHALLENGE_LIST_MAX,
  CHALLENGE_MAX_TOSSUPS,
  CHALLENGE_MIN_TOSSUPS,
  CHALLENGE_REJECTED_SET_ERROR,
  filterChallengeTossup,
  parseChallengeResults,
  parseChallengeTossup,
  totalPoints,
  type ChallengeDetail,
  type ChallengeResult,
  type ChallengeStatus,
  type ChallengeSummary,
  type ChallengeTossup,
} from './challengeCore';
import { hasAcceptedTerms, reasonText } from './chatPolicy';
import type { HubPublisher } from './chatTypes';

export interface ChallengeDeps {
  auth: AuthStore;
  db: D1Database;
  hub: HubPublisher | null;
  ctx: RequestContext;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function parseJson<T>(text: unknown, fallback: T): T {
  try {
    return typeof text === 'string' ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
}

async function publish(deps: ChallengeDeps, userIds: number[]): Promise<void> {
  if (!deps.hub || userIds.length === 0) return;
  try {
    await deps.hub.publish({ targets: [...new Set(userIds)], event: { t: 'challenges' } });
  } catch (err) {
    console.error('challenge hub publish failed', err);
  }
}

async function areFriends(db: D1Database, a: number, b: number): Promise<boolean> {
  const [x, y] = a < b ? [a, b] : [b, a];
  const row = await db
    .prepare('SELECT status FROM friendships WHERE user_a = ? AND user_b = ?')
    .bind(x, y)
    .first<{ status: string }>();
  return row?.status === 'accepted';
}

interface ChallengeRow {
  id: number;
  fromUser: number;
  toUser: number;
  n: number;
  tossups: string;
  createdAt: number;
  fromHidden: boolean;
  toHidden: boolean;
}

function toRow(r: Record<string, unknown>): ChallengeRow {
  return {
    id: num(r.id),
    fromUser: num(r.from_user),
    toUser: num(r.to_user),
    n: num(r.n),
    tossups: String(r.tossups ?? '[]'),
    createdAt: num(r.created_at),
    fromHidden: num(r.from_hidden) === 1,
    toHidden: num(r.to_hidden) === 1,
  };
}

interface ResultRow {
  userId: number;
  results: ChallengeResult[];
  total: number;
}

async function resultsFor(db: D1Database, ids: number[]): Promise<Map<number, ResultRow[]>> {
  const out = new Map<number, ResultRow[]>();
  if (ids.length === 0) return out;
  const res = await db
    .prepare(
      `SELECT challenge_id, user_id, results, total FROM challenge_results
        WHERE challenge_id IN (${ids.map(() => '?').join(',')})`,
    )
    .bind(...ids)
    .all<Record<string, unknown>>();
  for (const r of res.results ?? []) {
    const id = num(r.challenge_id);
    const list = out.get(id) ?? [];
    list.push({
      userId: num(r.user_id),
      results: parseJson<ChallengeResult[]>(r.results, []),
      total: num(r.total),
    });
    out.set(id, list);
  }
  return out;
}

async function usernames(db: D1Database, ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const uniq = [...new Set(ids)];
  if (uniq.length === 0) return out;
  const res = await db
    .prepare(`SELECT id, username FROM users WHERE id IN (${uniq.map(() => '?').join(',')})`)
    .bind(...uniq)
    .all<Record<string, unknown>>();
  for (const r of res.results ?? []) out.set(num(r.id), String(r.username ?? ''));
  return out;
}

function summarize(
  row: ChallengeRow,
  me: number,
  results: ResultRow[],
  names: Map<number, string>,
): ChallengeSummary {
  const sent = row.fromUser === me;
  const peerId = sent ? row.toUser : row.fromUser;
  const mine = results.find((r) => r.userId === me) ?? null;
  const theirs = results.find((r) => r.userId === peerId) ?? null;
  const status: ChallengeStatus = !mine ? 'your_turn' : !theirs ? 'their_turn' : 'done';
  return {
    id: row.id,
    direction: sent ? 'sent' : 'received',
    peer: { userId: peerId, username: names.get(peerId) ?? '' },
    n: row.n,
    createdAt: row.createdAt,
    status,
    myTotal: mine ? mine.total : null,
    theirTotal: mine && theirs ? theirs.total : null,
  };
}

function detail(
  row: ChallengeRow,
  me: number,
  results: ResultRow[],
  names: Map<number, string>,
): ChallengeDetail {
  const s = summarize(row, me, results, names);
  const mine = results.find((r) => r.userId === me) ?? null;
  const theirs = results.find((r) => r.userId === s.peer.userId) ?? null;
  return {
    ...s,
    tossups: parseJson<ChallengeTossup[]>(row.tossups, []),
    mine: mine ? mine.results : null,
    theirs: mine && theirs ? theirs.results : null,
  };
}

async function loadChallenge(db: D1Database, id: number, me: number): Promise<ChallengeRow | null> {
  const r = await db
    .prepare('SELECT * FROM challenges WHERE id = ? AND (from_user = ? OR to_user = ?)')
    .bind(id, me, me)
    .first<Record<string, unknown>>();
  return r ? toRow(r) : null;
}

async function detailResponse(deps: ChallengeDeps, row: ChallengeRow, me: number): Promise<Response> {
  const results = (await resultsFor(deps.db, [row.id])).get(row.id) ?? [];
  const names = await usernames(deps.db, [row.fromUser, row.toUser]);
  return json({ challenge: detail(row, me, results, names) });
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleList(deps: ChallengeDeps, me: number): Promise<Response> {
  const res = await deps.db
    .prepare(
      `SELECT * FROM challenges
        WHERE (from_user = ?1 AND from_hidden = 0) OR (to_user = ?1 AND to_hidden = 0)
        ORDER BY created_at DESC, id DESC
        LIMIT ?2`,
    )
    .bind(me, CHALLENGE_LIST_MAX)
    .all<Record<string, unknown>>();
  const rows = (res.results ?? []).map(toRow);
  const results = await resultsFor(
    deps.db,
    rows.map((r) => r.id),
  );
  const names = await usernames(
    deps.db,
    rows.flatMap((r) => [r.fromUser, r.toUser]),
  );
  const challenges = rows.map((r) => summarize(r, me, results.get(r.id) ?? [], names));
  const yourTurn = challenges.filter((c) => c.status === 'your_turn').length;
  return json({ challenges, yourTurn });
}

async function handleCreate(request: Request, deps: ChallengeDeps, me: number): Promise<Response> {
  const now = deps.ctx.now;
  const actor = await deps.db
    .prepare('SELECT role, tos_version FROM users WHERE id = ?')
    .bind(me)
    .first<Record<string, unknown>>();
  const tos = actor?.tos_version;
  if (!actor || !hasAcceptedTerms({ role: String(actor.role), tosVersion: typeof tos === 'string' ? tos : null })) {
    return json({ error: reasonText('terms'), reason: 'terms' }, 403);
  }

  const body = await readBody(request);
  if (!body) return json({ error: 'invalid body' }, 400);
  const toUserId = typeof body.toUserId === 'number' && Number.isSafeInteger(body.toUserId) ? body.toUserId : null;
  if (toUserId === null) return json({ error: 'Pick a friend to challenge.' }, 400);
  if (toUserId === me) return json({ error: "You can't challenge yourself." }, 400);

  const rawTossups = body.tossups;
  if (
    !Array.isArray(rawTossups) ||
    rawTossups.length < CHALLENGE_MIN_TOSSUPS ||
    rawTossups.length > CHALLENGE_MAX_TOSSUPS
  ) {
    return json({ error: `A challenge is ${CHALLENGE_MIN_TOSSUPS} to ${CHALLENGE_MAX_TOSSUPS} tossups.` }, 400);
  }
  const tossups: ChallengeTossup[] = [];
  for (const raw of rawTossups) {
    const parsed = parseChallengeTossup(raw);
    if (!parsed) return json({ error: 'invalid tossup' }, 400);
    const filtered = filterChallengeTossup(parsed);
    if (!filtered) return json({ error: CHALLENGE_REJECTED_SET_ERROR }, 400);
    tossups.push(filtered);
  }
  const results = parseChallengeResults(body.results, tossups.length);
  if (!results) return json({ error: 'Play every tossup in the set before sending it.' }, 400);

  // Friends only. An unknown id gets the same answer as a non-friend.
  if (!(await areFriends(deps.db, me, toUserId))) {
    return json({ error: CHALLENGE_FRIENDS_ONLY_ERROR }, 403);
  }

  const sentToday = await deps.db
    .prepare('SELECT COUNT(*) AS n FROM challenges WHERE from_user = ? AND created_at > ?')
    .bind(me, now - DAY_MS)
    .first<{ n: number }>();
  if (num(sentToday?.n) >= CHALLENGE_DAILY_LIMIT) {
    return json({ error: 'That is plenty of challenges for today. Try again tomorrow.' }, 429);
  }

  const inserted = await deps.db
    .prepare(
      `INSERT INTO challenges (from_user, to_user, n, tossups, created_at)
       VALUES (?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(me, toUserId, tossups.length, JSON.stringify(tossups), now)
    .first<{ id: number }>();
  const id = num(inserted?.id);
  await deps.db
    .prepare(
      `INSERT INTO challenge_results (challenge_id, user_id, results, total, finished_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(id, me, JSON.stringify(results), totalPoints(results), now)
    .run();

  await publish(deps, [toUserId]);
  const row = await loadChallenge(deps.db, id, me);
  if (!row) return json({ error: 'not found' }, 404);
  const names = await usernames(deps.db, [row.fromUser, row.toUser]);
  return json({
    challenge: summarize(row, me, [{ userId: me, results, total: totalPoints(results) }], names),
  });
}

async function handleResults(
  request: Request,
  deps: ChallengeDeps,
  me: number,
  row: ChallengeRow,
): Promise<Response> {
  if (row.toUser !== me) return json({ error: 'You already played this set.' }, 409);
  const existing = await deps.db
    .prepare('SELECT 1 AS x FROM challenge_results WHERE challenge_id = ? AND user_id = ?')
    .bind(row.id, me)
    .first();
  if (existing) return json({ error: 'You already played this set.' }, 409);
  const body = await readBody(request);
  const results = parseChallengeResults(body?.results, row.n);
  if (!results) return json({ error: 'invalid results' }, 400);
  await deps.db
    .prepare(
      `INSERT INTO challenge_results (challenge_id, user_id, results, total, finished_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(row.id, me, JSON.stringify(results), totalPoints(results), deps.ctx.now)
    .run();
  await publish(deps, [row.fromUser]);
  return detailResponse(deps, row, me);
}

async function handleHide(deps: ChallengeDeps, me: number, row: ChallengeRow): Promise<Response> {
  const col = row.fromUser === me ? 'from_hidden' : 'to_hidden';
  await deps.db.prepare(`UPDATE challenges SET ${col} = 1 WHERE id = ?`).bind(row.id).run();
  return json({ ok: true });
}

/**
 * Handles /api/challenges and /api/challenges/*. Returns null for anything
 * else so the caller can fall through.
 */
export async function handleChallenges(request: Request, deps: ChallengeDeps): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== '/api/challenges' && !path.startsWith('/api/challenges/')) return null;

  const user = await requireUser(request, deps.auth, deps.ctx.now);
  if (!user) return json({ error: 'not signed in' }, 401);
  const me = user.id;

  if (path === '/api/challenges') {
    if (request.method === 'GET') return handleList(deps, me);
    if (request.method === 'POST') return handleCreate(request, deps, me);
    return json({ error: 'method not allowed' }, 405);
  }

  const m = /^\/api\/challenges\/(\d{1,15})(?:\/(results|hide))?$/.exec(path);
  if (!m) return json({ error: 'not found' }, 404);
  const row = await loadChallenge(deps.db, Number(m[1]), me);
  if (!row) return json({ error: 'not found' }, 404);

  if (!m[2]) {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    return detailResponse(deps, row, me);
  }
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (m[2] === 'results') return handleResults(request, deps, me, row);
  return handleHide(deps, me, row);
}
