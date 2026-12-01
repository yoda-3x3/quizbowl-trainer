/**
 * Friend challenges + per-account layout, against node:sqlite with every
 * migration applied (chatTestDb). Covers friends-only sends, the Terms gate,
 * hidden-until-you-play results, and that nothing a sender sees depends on
 * who the recipient is.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { d1Store } from '../auth';
import {
  CHALLENGE_DAILY_LIMIT,
  CHALLENGE_FRIENDS_ONLY_ERROR,
  CHALLENGE_REJECTED_SET_ERROR,
  compareChallenge,
  filterLongText,
  parseChallengeResult,
  rowWinner,
  type ChallengeResult,
  type ChallengeTossup,
} from '../challengeCore';
import { handleChallenges } from '../challenges';
import { SLUR_WORDS } from '../chatFilter';
import { handleLayout } from '../layout';
import { FakeHub, T0, addUser, befriend, makeTestDb, req, someBot, type TestDb } from './chatTestDb';

const ctx = { ip: '127.0.0.1', colo: 'local', now: T0 };

let t: TestDb;
let hub: FakeHub;

async function call(path: string, cookie: string | null, body?: unknown, method?: string) {
  const r = req(path, cookie, { ...(body !== undefined ? { body } : {}), ...(method ? { method } : {}) });
  const res = path === '/api/me/layout'
    ? await handleLayout(r, { auth: d1Store(t.db), db: t.db, ctx })
    : await handleChallenges(r, { auth: d1Store(t.db), db: t.db, hub, ctx });
  if (!res) throw new Error(`unrouted ${path}`);
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as any };
}

function tossup(i: number): ChallengeTossup {
  return {
    id: `t${i}`,
    question: `This is <b>question ${i}</b> (*) about a thing. For 10 points, name it.`,
    questionSanitized: `This is question ${i} (*) about a thing. For 10 points, name it.`,
    answer: `<b><u>Answer ${i}</u></b>`,
    answerSanitized: `Answer ${i} [accept Thing ${i}]`,
    category: 'History',
    subcategory: 'European History',
    difficulty: 3,
    setName: 'Test Set',
    setYear: 2024,
    packetNumber: 1,
    questionNumber: i,
    source: 'qbreader',
  };
}

const R = (points: number, buzz: number | null = 5, total = 14): ChallengeResult => ({
  buzzWordIndex: buzz,
  totalWords: total,
  points,
  directive: points > 0 ? 'accept' : points < 0 ? 'reject' : null,
});

const SET = [tossup(1), tossup(2), tossup(3)];
const MINE = [R(15, 2), R(10, 9), R(-5, 4)];

beforeEach(() => {
  t = makeTestDb();
  hub = new FakeHub();
});

describe('challengeCore', () => {
  it('row winner: points first, then the earlier correct buzz', () => {
    expect(rowWinner(R(15, 2), R(10, 2))).toBe('me');
    expect(rowWinner(R(-5), R(0, null))).toBe('them');
    expect(rowWinner(R(10, 3), R(10, 8))).toBe('me');
    expect(rowWinner(R(10, 8), R(10, 3))).toBe('them');
    expect(rowWinner(R(10, 5), R(10, 5))).toBe('tie');
    expect(rowWinner(R(0, null), R(0, null))).toBe('tie');
    expect(rowWinner(R(10), null)).toBe('tie');
  });

  it('compares a whole set: totals, wins and the overall winner', () => {
    const c = compareChallenge(SET, MINE, [R(10, 4), R(10, 5), R(0, null)]);
    expect(c.myTotal).toBe(20);
    expect(c.theirTotal).toBe(20);
    expect(c.rows.map((r) => r.winner)).toEqual(['me', 'them', 'them']);
    expect(c.rows[0]!.answer).toBe('Answer 1');
    // Equal totals: more tossups taken wins.
    expect(c.winner).toBe('them');
    const one = compareChallenge(SET, MINE, null);
    expect(one.theirTotal).toBe(0);
    expect(one.rows.every((r) => r.winner === 'tie')).toBe(true);
  });

  it('validates results: point values, buzz inside the question, directive', () => {
    expect(parseChallengeResult(R(15))).not.toBeNull();
    expect(parseChallengeResult({ ...R(15), points: 20 })).toBeNull();
    expect(parseChallengeResult({ ...R(10), buzzWordIndex: 14 })).toBeNull();
    expect(parseChallengeResult({ ...R(10), directive: 'maybe' })).toBeNull();
    expect(parseChallengeResult({ buzzWordIndex: null, totalWords: 10, points: 0, directive: null })).not.toBeNull();
  });

  it('filters long text in chunks: masks swears, refuses blocked terms, keeps the rest byte for byte', () => {
    const long = `${'word '.repeat(300)}end`;
    expect(filterLongText(long)).toEqual({ ok: true, text: long });
    const masked = filterLongText(`${'clue '.repeat(150)}what the fuck  is this`);
    expect(masked.ok && masked.text.includes('f***')).toBe(true);
    expect(masked.ok && masked.text.includes('what the f***  is this')).toBe(true);
  });
});

describe('/api/challenges', () => {
  it('needs a session', async () => {
    expect((await call('/api/challenges', null)).status).toBe(401);
  });

  it('sends to a friend, hides their score until you play, then compares', async () => {
    const a = addUser(t, 'alice');
    const b = addUser(t, 'bob');
    befriend(t, a.id, b.id);

    const sent = await call('/api/challenges', a.cookie, { toUserId: b.id, tossups: SET, results: MINE });
    expect(sent.status).toBe(200);
    expect(sent.body.challenge).toMatchObject({
      direction: 'sent',
      peer: { userId: b.id, username: 'bob' },
      n: 3,
      status: 'their_turn',
      myTotal: 20,
      theirTotal: null,
    });
    expect(hub.published).toEqual([{ targets: [b.id], event: { t: 'challenges' } }]);
    const id = sent.body.challenge.id as number;

    const list = await call('/api/challenges', b.cookie);
    expect(list.body.yourTurn).toBe(1);
    expect(list.body.challenges[0]).toMatchObject({ id, direction: 'received', status: 'your_turn', myTotal: null, theirTotal: null });

    const before = await call(`/api/challenges/${id}`, b.cookie);
    expect(before.body.challenge.tossups).toHaveLength(3);
    expect(before.body.challenge.mine).toBeNull();
    expect(before.body.challenge.theirs).toBeNull();

    hub.clear();
    const played = await call(`/api/challenges/${id}/results`, b.cookie, { results: [R(10, 6), R(10, 5), R(0, null)] });
    expect(played.status).toBe(200);
    expect(played.body.challenge).toMatchObject({ status: 'done', myTotal: 20, theirTotal: 20 });
    expect(played.body.challenge.theirs).toHaveLength(3);
    expect(hub.published).toEqual([{ targets: [a.id], event: { t: 'challenges' } }]);

    // Once only, and never by the sender.
    expect((await call(`/api/challenges/${id}/results`, b.cookie, { results: MINE })).status).toBe(409);
    expect((await call(`/api/challenges/${id}/results`, a.cookie, { results: MINE })).status).toBe(409);

    const aView = await call(`/api/challenges/${id}`, a.cookie);
    expect(aView.body.challenge).toMatchObject({ status: 'done', myTotal: 20, theirTotal: 20 });

    // Strangers can't see it.
    const c = addUser(t, 'carol');
    expect((await call(`/api/challenges/${id}`, c.cookie)).status).toBe(404);

    // Hiding clears it from your own list only.
    expect((await call(`/api/challenges/${id}/hide`, b.cookie, {})).status).toBe(200);
    expect((await call('/api/challenges', b.cookie)).body.challenges).toHaveLength(0);
    expect((await call('/api/challenges', a.cookie)).body.challenges).toHaveLength(1);
  });

  it('friends only: strangers, pending requests and unknown ids all get the same refusal', async () => {
    const a = addUser(t, 'alice');
    const stranger = addUser(t, 'stranger');
    const pending = addUser(t, 'pending');
    t.raw
      .prepare(
        `INSERT INTO friendships (user_a, user_b, status, requested_by, suppressed, created_at)
         VALUES (?, ?, 'pending', ?, 0, ?)`,
      )
      .run(Math.min(a.id, pending.id), Math.max(a.id, pending.id), a.id, T0);
    const bot = someBot(t);
    const bodies = [];
    for (const to of [stranger.id, pending.id, bot.id, 999_999]) {
      const r = await call('/api/challenges', a.cookie, { toUserId: to, tossups: SET, results: MINE });
      expect(r.status).toBe(403);
      bodies.push(r.text);
    }
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0]!).error).toBe(CHALLENGE_FRIENDS_ONLY_ERROR);
    expect(hub.published).toEqual([]);
  });

  it('what the sender sees never depends on the recipient being a bot', async () => {
    const a = addUser(t, 'alice');
    const human = addUser(t, 'quiet');
    const bot = someBot(t);
    befriend(t, a.id, human.id);
    befriend(t, a.id, bot.id);
    const norm = (body: any, peer: { id: number; username: string }) =>
      JSON.stringify(body)
        .replaceAll(`"userId":${peer.id}`, '"userId":0')
        .replaceAll(`"username":"${peer.username}"`, '"username":""')
        .replace(/"id":\d+/g, '"id":0');

    const toHuman = await call('/api/challenges', a.cookie, { toUserId: human.id, tossups: SET, results: MINE });
    const toBot = await call('/api/challenges', a.cookie, { toUserId: bot.id, tossups: SET, results: MINE });
    expect(toHuman.status).toBe(toBot.status);
    expect(norm(toBot.body, { id: bot.id, username: bot.username })).toBe(
      norm(toHuman.body, { id: human.id, username: 'quiet' }),
    );
    // Both recipients were notified the same way.
    expect(hub.published).toEqual([
      { targets: [human.id], event: { t: 'challenges' } },
      { targets: [bot.id], event: { t: 'challenges' } },
    ]);

    const list = await call('/api/challenges', a.cookie);
    const [first, second] = list.body.challenges;
    expect(Object.keys(first).sort()).toEqual(Object.keys(second).sort());
    expect(first.status).toBe(second.status);
    const dBot = await call(`/api/challenges/${toBot.body.challenge.id}`, a.cookie);
    const dHuman = await call(`/api/challenges/${toHuman.body.challenge.id}`, a.cookie);
    expect(norm(dBot.body, { id: bot.id, username: bot.username })).toBe(
      norm(dHuman.body, { id: human.id, username: 'quiet' }),
    );
  });

  it('needs the current Terms to send (same refusal as chat)', async () => {
    const a = addUser(t, 'alice', { tosVersion: null });
    const b = addUser(t, 'bob');
    befriend(t, a.id, b.id);
    const r = await call('/api/challenges', a.cookie, { toUserId: b.id, tossups: SET, results: MINE });
    expect(r.status).toBe(403);
    expect(r.body.reason).toBe('terms');
  });

  it('validates the set: size, shape, played results, filtered text', async () => {
    const a = addUser(t, 'alice');
    const b = addUser(t, 'bob');
    befriend(t, a.id, b.id);
    const send = (tossups: unknown, results: unknown) =>
      call('/api/challenges', a.cookie, { toUserId: b.id, tossups, results });
    expect((await send([], [])).status).toBe(400);
    expect((await send(Array.from({ length: 11 }, (_, i) => tossup(i)), [])).status).toBe(400);
    expect((await send([{ ...tossup(1), difficulty: 'hard' }], [R(10)])).status).toBe(400);
    expect((await send(SET, MINE.slice(0, 2))).status).toBe(400);
    expect((await call('/api/challenges', a.cookie, { toUserId: a.id, tossups: SET, results: MINE })).status).toBe(400);

    const swear = await send([{ ...tossup(1), setName: 'shit set' }], [R(10)]);
    expect(swear.status).toBe(200);
    const d = await call(`/api/challenges/${swear.body.challenge.id}`, b.cookie);
    expect(d.body.challenge.tossups[0].setName).toBe('s*** set');
  });

  it('caps sends per day', async () => {
    const a = addUser(t, 'alice');
    const b = addUser(t, 'bob');
    befriend(t, a.id, b.id);
    for (let i = 0; i < CHALLENGE_DAILY_LIMIT; i++) {
      expect((await call('/api/challenges', a.cookie, { toUserId: b.id, tossups: [tossup(i)], results: [R(10)] })).status).toBe(200);
    }
    expect((await call('/api/challenges', a.cookie, { toUserId: b.id, tossups: [tossup(1)], results: [R(10)] })).status).toBe(429);
  });

  it('refuses a set with blocked language', async () => {
    const a = addUser(t, 'alice');
    const b = addUser(t, 'bob');
    befriend(t, a.id, b.id);
    const bad = { ...tossup(1), questionSanitized: `${'clue '.repeat(120)}${SLUR_WORDS[0]} more clues` };
    const r = await call('/api/challenges', a.cookie, { toUserId: b.id, tossups: [bad], results: [R(10)] });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(CHALLENGE_REJECTED_SET_ERROR);
    expect(hub.published).toEqual([]);
  });
});

describe('/api/me/layout', () => {
  it('needs a session', async () => {
    expect((await call('/api/me/layout', null)).status).toBe(401);
  });

  it('saves per surface and returns only your own', async () => {
    const a = addUser(t, 'alice');
    const b = addUser(t, 'bob');
    expect((await call('/api/me/layout', a.cookie)).body).toEqual({ layouts: {} });
    const put = await call('/api/me/layout', a.cookie, { surface: 'home', order: ['numbers', 'tossup', 'tossup'], hidden: ['oac'] }, 'PUT');
    expect(put.status).toBe(200);
    expect(put.body.layout).toEqual({ order: ['numbers', 'tossup'], hidden: ['oac'] });
    await call('/api/me/layout', a.cookie, { surface: 'home', order: ['drilling'], hidden: [] }, 'PUT');
    await call('/api/me/layout', a.cookie, { surface: 'profile', order: ['recent', 'head'], hidden: [] }, 'PUT');
    expect((await call('/api/me/layout', a.cookie)).body.layouts).toEqual({
      home: { order: ['drilling'], hidden: [] },
      profile: { order: ['recent', 'head'], hidden: [] },
    });
    expect((await call('/api/me/layout', b.cookie)).body).toEqual({ layouts: {} });
  });

  it('rejects unknown surfaces and malformed ids', async () => {
    const a = addUser(t, 'alice');
    expect((await call('/api/me/layout', a.cookie, { surface: 'admin', order: [] }, 'PUT')).status).toBe(400);
    expect((await call('/api/me/layout', a.cookie, { surface: 'home', order: ['<script>'] }, 'PUT')).status).toBe(400);
    expect((await call('/api/me/layout', a.cookie, { surface: 'home', order: Array.from({ length: 41 }, (_, i) => `c${i}`) }, 'PUT')).status).toBe(400);
  });
});
