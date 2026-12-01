import { describe, expect, it } from 'vitest';
import {
  addBot,
  applyJudgement,
  attachMatch,
  buzz,
  createRoom,
  finishReading,
  join,
  leave,
  nextQuestion,
  snapshot,
  startQuestion,
  type Outcome,
  type RoomState,
} from '../engine';
import type { ChatActorRow, ChatMessageView, ChatStore } from '../chatTypes';
import { roomChannel, roomSideChannel } from '../chatTypes';
import { ACCOUNT_AGE_GATE_MS } from '../chatPolicy';
import { TOS_VERSION } from '../terms';
import {
  BOT_CHAT_DELAY_MAX_MS,
  BOT_CHAT_DELAY_MIN_MS,
  BOT_CHAT_MAX_LATE_MS,
  BOT_CHAT_MAX_PER_MATCH,
  botChatAfterCommit,
  botChatOnHumanJoin,
  botChatWake,
  chatRecipients,
  chatSnapshot,
  isChatLocked,
  loadJoinChat,
  queueBotLine,
  sendRoomChat,
  setChatLock,
  sideChatRecipients,
  takeDueBotLine,
} from '../roomChat';
import { buildSchedule } from '../../../src/engine/pacing';

const WORDS = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu'.split(' ');
const SCHEDULE = buildSchedule(WORDS, 150);
const LAST = SCHEDULE[SCHEDULE.length - 1] as number;
const T0 = 10_000_000_000;
const OLD = T0 - 30 * ACCOUNT_AGE_GATE_MS;
/** Bots never plan a buzz with this, so only the test drives the question. */
const NO_BOT_PLAN = () => 0.99;

function ask(s: RoomState, now: number, id = 'q1'): Outcome {
  return startQuestion(
    s,
    {
      question: {
        id,
        words: WORDS,
        powerIndex: 4,
        category: 'Science',
        subcategory: 'Biology',
        difficulty: 4,
        setName: 'Test Set',
      },
      answerline: 'mitochondria',
      answerSanitized: 'mitochondria',
      schedule: SCHEDULE,
    },
    now,
    NO_BOT_PLAN,
  );
}

function actor(id: number, over: Partial<ChatActorRow> = {}): ChatActorRow {
  return {
    id,
    username: `user${id}`,
    role: 'user',
    createdAt: OLD,
    chatMutedUntil: null,
    tosVersion: TOS_VERSION,
    ...over,
  };
}

interface StoredMessage extends ChatMessageView {
  deleted?: boolean;
}

function fakeStore(users: ChatActorRow[], blocks: Array<[number, number]> = []) {
  const byId = new Map(users.map((u) => [u.id, u]));
  const messages: StoredMessage[] = [];
  let nextId = 1;
  const peers = (id: number) =>
    blocks.flatMap(([a, b]) => (a === id ? [b] : b === id ? [a] : []));
  const store: ChatStore & { messages: StoredMessage[] } = {
    messages,
    async getActor(userId) {
      return byId.get(userId) ?? null;
    },
    async recentByUser(userId, since) {
      return messages
        .filter((m) => m.userId === userId && m.createdAt >= since)
        .map((m) => ({ createdAt: m.createdAt, body: m.body }));
    },
    async insertMessage(m) {
      const view: StoredMessage = {
        id: nextId++,
        channel: m.channel,
        userId: m.userId,
        username: byId.get(m.userId)?.username ?? '?',
        body: m.body,
        createdAt: m.createdAt,
      };
      messages.push(view);
      return view;
    },
    async listChannel(channel, viewerId, opts) {
      const hidden = new Set(viewerId ? peers(viewerId) : []);
      const rows = messages.filter(
        (m) =>
          m.channel === channel &&
          !m.deleted &&
          !hidden.has(m.userId) &&
          (opts.since === undefined || m.createdAt >= opts.since) &&
          (opts.beforeId === undefined || m.id < opts.beforeId),
      );
      return rows.slice(-opts.limit);
    },
    async blockedPeers(userId) {
      return peers(userId);
    },
    async randomBot() {
      return null;
    },
  };
  return store;
}

function casualRoom(): RoomState {
  return createRoom('ABCD');
}

function matchRoom(regulationTossups = 20): RoomState {
  const s = createRoom('MTCH');
  attachMatch(s, {
    tournamentId: 0,
    matchId: 7,
    entrantAKey: 'u:1',
    entrantBKey: 'u:900',
    regulationTossups,
    kind: 'quickplay',
  });
  return s;
}

/** Match room with bot (user 900, side b) seated, and human user 1 on side a. */
function botMatch(regulationTossups = 20): RoomState {
  const s = matchRoom(regulationTossups);
  addBot(s, 'bot', 'Rival', 3, T0, 'b', 900);
  join(s, 'h', 'Me', T0, 'a', 1);
  return s;
}

const always = () => 0;
const never = () => 0.99;

// ---------------------------------------------------------------------------

describe('send pipeline', () => {
  it('rejects guests with signed_out without touching the store', async () => {
    const s = casualRoom();
    join(s, 'g', 'Guest', T0);
    const res = await sendRoomChat({ store: null, s, userId: undefined, body: 'hi', now: T0 });
    expect(res).toEqual({ ok: false, reply: { t: 'chatRejected', reason: 'signed_out' } });
  });

  it('rejects a session whose account is gone as signed_out', async () => {
    const s = casualRoom();
    const res = await sendRoomChat({ store: fakeStore([]), s, userId: 5, body: 'hi', now: T0 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reply.reason).toBe('signed_out');
  });

  it('uses the account username, never the client-chosen player name', async () => {
    const s = casualRoom();
    join(s, 'p1', 'ImpersonatedAdmin', T0, undefined, 1);
    const store = fakeStore([actor(1, { username: 'realname' })]);
    const res = await sendRoomChat({ store, s, userId: 1, body: 'hello', now: T0 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.message.username).toBe('realname');
      expect(res.message.channel).toBe(roomChannel('ABCD'));
    }
  });

  it('checks muted, then too_new, then locked', async () => {
    const s = matchRoom();
    join(s, 'p1', 'A', T0, 'a', 1);
    ask(s, T0);
    expect(isChatLocked(s)).toBe(true);
    const store = fakeStore([
      actor(1, { chatMutedUntil: T0 + 1000, createdAt: T0 - 1000 }),
      actor(2, { createdAt: T0 - 1000 }),
      actor(3),
    ]);
    const reason = async (userId: number) => {
      const r = await sendRoomChat({ store, s, userId, body: 'hi', now: T0 + 10 });
      return r.ok ? 'ok' : r.reply;
    };
    expect(await reason(1)).toEqual({ t: 'chatRejected', reason: 'muted', until: T0 + 1000 });
    expect(await reason(2)).toEqual({
      t: 'chatRejected',
      reason: 'too_new',
      until: T0 - 1000 + ACCOUNT_AGE_GATE_MS,
    });
    expect(await reason(3)).toEqual({ t: 'chatRejected', reason: 'locked' });
    expect(store.messages).toHaveLength(0);
  });

  it('locked beats content and rate checks', async () => {
    const s = matchRoom();
    ask(s, T0);
    const store = fakeStore([actor(3)]);
    const r = await sendRoomChat({ store, s, userId: 3, body: '   ', now: T0 });
    expect(!r.ok && r.reply.reason).toBe('locked');
  });

  it('rejects empty and over-long bodies after the gates', async () => {
    const s = casualRoom();
    const store = fakeStore([actor(3)]);
    const empty = await sendRoomChat({ store, s, userId: 3, body: '  ', now: T0 });
    expect(!empty.ok && empty.reply.reason).toBe('empty');
    const long = await sendRoomChat({ store, s, userId: 3, body: 'x'.repeat(501), now: T0 });
    expect(!long.ok && long.reply.reason).toBe('too_long');
    const notString = await sendRoomChat({ store, s, userId: 3, body: { evil: true }, now: T0 });
    expect(!notString.ok && notString.reply.reason).toBe('empty');
  });

  it('rate-limits after 5 messages in 10s and refuses duplicates', async () => {
    const s = casualRoom();
    const store = fakeStore([actor(3)]);
    for (let i = 0; i < 5; i++) {
      const r = await sendRoomChat({ store, s, userId: 3, body: `msg ${i}`, now: T0 + i * 100 });
      expect(r.ok).toBe(true);
    }
    const sixth = await sendRoomChat({ store, s, userId: 3, body: 'msg 6', now: T0 + 600 });
    expect(sixth.ok).toBe(false);
    if (!sixth.ok) {
      expect(sixth.reply.reason).toBe('rate_limited');
      expect(sixth.reply.retryAfterMs).toBeGreaterThan(0);
    }
    const dup = await sendRoomChat({ store, s, userId: 3, body: 'MSG 4', now: T0 + 20_000 });
    expect(!dup.ok && dup.reply.reason).toBe('duplicate');
    expect(store.messages).toHaveLength(5);
  });

  it('masks profanity in what is stored and broadcast', async () => {
    const s = casualRoom();
    const store = fakeStore([actor(3)]);
    const r = await sendRoomChat({ store, s, userId: 3, body: 'what the fuck', now: T0 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.message.body).toBe('what the f***');
    expect(store.messages[0]?.body).toBe('what the f***');
  });

  it('refuses slurs outright', async () => {
    const s = casualRoom();
    const store = fakeStore([actor(3)]);
    const { SLUR_WORDS } = await import('../chatFilter');
    const r = await sendRoomChat({ store, s, userId: 3, body: `you ${SLUR_WORDS[0]}`, now: T0 });
    expect(!r.ok && r.reply.reason).toBe('blocked_language');
  });
});

describe('block filtering on broadcast', () => {
  const viewers = [
    { key: 'sender', userId: 1, blocked: new Set<number>() },
    { key: 'blockedSender', userId: 2, blocked: new Set([1]) },
    { key: 'blockedBySender', userId: 3, blocked: new Set<number>() },
    { key: 'friend', userId: 4, blocked: new Set<number>() },
    { key: 'guest' },
  ];

  it('skips viewers in a block relation with the sender, either direction', () => {
    expect(chatRecipients(viewers, 1, new Set([3]))).toEqual(['sender', 'friend', 'guest']);
  });

  it('delivers to everyone when nobody blocked anybody', () => {
    expect(chatRecipients(viewers, 4, new Set())).toEqual([
      'sender',
      'blockedSender',
      'blockedBySender',
      'friend',
      'guest',
    ]);
  });
});

describe('history on join', () => {
  it('sends the last hour (max 50), minus blocked peers, and caches the block list', async () => {
    const store = fakeStore([actor(1), actor(2), actor(3)], [[1, 2]]);
    const ch = roomChannel('ABCD');
    await store.insertMessage({ channel: ch, userId: 3, body: 'too old', createdAt: T0 - 3_700_000 });
    await store.insertMessage({ channel: ch, userId: 2, body: 'from blocked', createdAt: T0 - 1000 });
    await store.insertMessage({ channel: ch, userId: 3, body: 'fresh', createdAt: T0 - 500 });
    await store.insertMessage({ channel: 'room:ZZZZ', userId: 3, body: 'other room', createdAt: T0 });

    const signedIn = await loadJoinChat(store, 'ABCD', 1, T0);
    expect(signedIn.history.map((m) => m.body)).toEqual(['fresh']);
    expect([...signedIn.blocked]).toEqual([2]);

    const guest = await loadJoinChat(store, 'ABCD', undefined, T0);
    expect(guest.history.map((m) => m.body)).toEqual(['from blocked', 'fresh']);
    expect(guest.blocked.size).toBe(0);
  });

  it('caps history at 50 messages, newest kept, oldest first', async () => {
    const store = fakeStore([actor(3)]);
    for (let i = 0; i < 60; i++) {
      await store.insertMessage({ channel: roomChannel('ABCD'), userId: 3, body: `m${i}`, createdAt: T0 - 60_000 + i });
    }
    const { history } = await loadJoinChat(store, 'ABCD', 3, T0);
    expect(history).toHaveLength(50);
    expect(history[0]?.body).toBe('m10');
    expect(history[49]?.body).toBe('m59');
  });
});

describe('chat lock', () => {
  it('match rooms lock during reading and buzzed, open when resolved and in lobby', () => {
    const s = matchRoom();
    join(s, 'p1', 'A', T0, 'a', 1);
    join(s, 'p2', 'B', T0, 'b', 2);
    expect(snapshot(s, T0).chat).toEqual({ locked: false, lockDuringQuestions: true, hostPlayerId: null });
    ask(s, T0);
    expect(snapshot(s, T0).chat?.locked).toBe(true);
    buzz(s, 'p1', T0 + LAST - 10);
    expect(s.phase).toBe('buzzed');
    expect(snapshot(s, T0 + LAST).chat?.locked).toBe(true);
    applyJudgement(s, 'p1', 'mitochondria', { directive: 'accept' }, T0 + LAST);
    expect(s.phase).toBe('resolved');
    expect(snapshot(s, T0 + LAST).chat?.locked).toBe(false);
    nextQuestion(s, T0 + LAST);
    expect(chatSnapshot(s).locked).toBe(false);
  });

  it('ignores chatLock in match rooms', () => {
    const s = matchRoom();
    join(s, 'p1', 'A', T0, 'a', 1);
    expect(setChatLock(s, 'p1', 1, false).ok).toBe(false);
    // Even a stray stored setting cannot unlock a match room.
    s.chat = { lockDuringQuestions: false, hostPlayerId: 'p1' };
    ask(s, T0);
    expect(chatSnapshot(s)).toEqual({ locked: true, lockDuringQuestions: true, hostPlayerId: null });
  });

  it('lets only the casual host turn the lock off', () => {
    const s = casualRoom();
    join(s, 'g', 'Guest', T0);
    join(s, 'p1', 'Host', T0, undefined, 1);
    join(s, 'p2', 'Other', T0, undefined, 2);
    expect(chatSnapshot(s).hostPlayerId).toBe('p1');

    expect(setChatLock(s, 'p2', 2, false).ok).toBe(false);
    expect(setChatLock(s, 'g', undefined, false).ok).toBe(false);
    // Claiming the host's player id from another account does not work.
    expect(setChatLock(s, 'p1', 2, false).ok).toBe(false);
    expect(chatSnapshot(s).lockDuringQuestions).toBe(true);

    expect(setChatLock(s, 'p1', 1, false)).toEqual({ ok: true });
    ask(s, T0);
    expect(chatSnapshot(s)).toEqual({ locked: false, lockDuringQuestions: false, hostPlayerId: 'p1' });
    expect(setChatLock(s, 'p1', 1, true).ok).toBe(true);
    expect(chatSnapshot(s).locked).toBe(true);
  });

  it('casual rooms lock during questions by default', () => {
    const s = casualRoom();
    join(s, 'p1', 'A', T0, undefined, 1);
    ask(s, T0);
    expect(chatSnapshot(s).locked).toBe(true);
  });
});

describe('host assignment', () => {
  it('is the first signed-in joiner; guests never host', () => {
    const s = casualRoom();
    join(s, 'g', 'Guest', T0);
    expect(chatSnapshot(s).hostPlayerId).toBeNull();
    join(s, 'p1', 'A', T0, undefined, 1);
    join(s, 'p2', 'B', T0, undefined, 2);
    expect(chatSnapshot(s).hostPlayerId).toBe('p1');
  });

  it('passes to the next signed-in connected player when the host leaves', () => {
    const s = casualRoom();
    join(s, 'p1', 'A', T0, undefined, 1);
    join(s, 'g', 'Guest', T0);
    join(s, 'p2', 'B', T0, undefined, 2);
    join(s, 'p3', 'C', T0, undefined, 3);
    leave(s, 'p1', T0);
    expect(chatSnapshot(s).hostPlayerId).toBe('p2');
    // Coming back does not take it back.
    join(s, 'p1', 'A', T0, undefined, 1);
    expect(chatSnapshot(s).hostPlayerId).toBe('p2');
    leave(s, 'p2', T0);
    leave(s, 'p3', T0);
    expect(chatSnapshot(s).hostPlayerId).toBe('p1');
    leave(s, 'p1', T0);
    expect(chatSnapshot(s).hostPlayerId).toBeNull();
  });

  it('the leave snapshot already shows the new host', () => {
    const s = casualRoom();
    join(s, 'p1', 'A', T0, undefined, 1);
    join(s, 'p2', 'B', T0, undefined, 2);
    const out = leave(s, 'p1', T0);
    const state = out.messages.find((m) => m.t === 'state');
    expect(state?.t === 'state' && state.snapshot.chat?.hostPlayerId).toBe('p2');
  });

  it('a seated bot is never the host', () => {
    const s = casualRoom();
    addBot(s, 'bot', 'Rival', 3, T0, undefined, 900);
    expect(chatSnapshot(s).hostPlayerId).toBeNull();
    join(s, 'p1', 'A', T0, undefined, 1);
    expect(chatSnapshot(s).hostPlayerId).toBe('p1');
  });
});

// ---------------------------------------------------------------------------

/** Play one question where `who` buzzes at `at` ms and is judged. */
function playQuestion(
  s: RoomState,
  now: number,
  who: string,
  at: number,
  correct: boolean,
  random: () => number,
  id = 'q',
) {
  const reqs = [botChatAfterCommit(s, ask(s, now, id).messages, random)];
  reqs.push(botChatAfterCommit(s, buzz(s, who, now + at).messages, random));
  const judged = applyJudgement(s, who, 'x', { directive: correct ? 'accept' : 'reject' }, now + at + 10);
  reqs.push(botChatAfterCommit(s, judged.messages, random));
  return reqs.filter((r) => r !== null);
}

describe('bot chatter', () => {
  it('says something at match start when the human first joins (35% roll)', () => {
    const s = matchRoom();
    addBot(s, 'bot', 'Rival', 3, T0, 'b', 900);
    join(s, 'h', 'Me', T0, 'a', 1);
    expect(botChatOnHumanJoin(s, 'h', always)).toEqual({
      botPlayerId: 'bot',
      botUserId: 900,
      moment: 'match_start',
      opponentUserId: 1,
    });
    // One match-start event only.
    expect(botChatOnHumanJoin(s, 'h', always)).toBeNull();
  });

  it('rolls against 0.35', () => {
    const at = (r: number) => {
      const s = matchRoom();
      addBot(s, 'bot', 'Rival', 3, T0, 'b', 900);
      join(s, 'h', 'Me', T0, 'a', 1);
      return botChatOnHumanJoin(s, 'h', () => r);
    };
    expect(at(0.34)).not.toBeNull();
    expect(at(0.36)).toBeNull();
  });

  it('nothing in rooms without bots', () => {
    const s = matchRoom();
    join(s, 'h', 'Me', T0, 'a', 1);
    expect(botChatOnHumanJoin(s, 'h', always)).toBeNull();
    expect(playQuestion(s, T0, 'h', 1, true, always)).toEqual([]);
  });

  it('reacts to a human power once the question resolves', () => {
    const s = botMatch();
    const reqs = playQuestion(s, T0, 'h', 1, true, always);
    expect(reqs).toEqual([
      { botPlayerId: 'bot', botUserId: 900, moment: 'opp_power', opponentUserId: 1, category: 'Science' },
    ]);
  });

  it('a human neg alone resolves nothing until the question ends; then opp_neg', () => {
    const s = botMatch();
    botChatAfterCommit(s, ask(s, T0).messages, always);
    botChatAfterCommit(s, buzz(s, 'h', T0 + 1).messages, always);
    const neg = applyJudgement(s, 'h', 'x', { directive: 'reject' }, T0 + 20);
    expect(neg.messages.some((m) => m.t === 'judged' && m.points < 0)).toBe(true);
    expect(s.phase).toBe('reading');
    expect(botChatAfterCommit(s, neg.messages, always)).toBeNull();
    // Bot picks it up late (not a power): opp_neg outranks plain bot get.
    botChatAfterCommit(s, buzz(s, 'bot', T0 + LAST - 5).messages, always);
    const got = applyJudgement(s, 'bot', 'mitochondria', { directive: 'accept' }, T0 + LAST);
    expect(botChatAfterCommit(s, got.messages, always)?.moment).toBe('opp_neg');
  });

  it('reacts to its own neg and power, and to a human get', () => {
    const selfNeg = botMatch();
    botChatAfterCommit(selfNeg, ask(selfNeg, T0).messages, always);
    botChatAfterCommit(selfNeg, buzz(selfNeg, 'bot', T0 + 1).messages, always);
    botChatAfterCommit(selfNeg, applyJudgement(selfNeg, 'bot', 'x', { directive: 'reject' }, T0 + 2).messages, always);
    // Nobody else buzzes; the question reads out.
    const end = finishReading(selfNeg, T0 + LAST + 10);
    expect(selfNeg.phase).toBe('resolved');
    expect(botChatAfterCommit(selfNeg, end.messages, always)?.moment).toBe('self_neg');

    const selfPower = botMatch();
    expect(playQuestion(selfPower, T0, 'bot', 1, true, always)[0]?.moment).toBe('self_power');

    const humanGet = botMatch();
    expect(playQuestion(humanGet, T0, 'h', LAST - 5, true, always)[0]?.moment).toBe('opp_correct');

    const botGet = botMatch();
    expect(playQuestion(botGet, T0, 'bot', LAST - 5, true, always)).toEqual([]);
  });

  it('match end says win/loss instead of the last question moment', () => {
    const s = botMatch(1);
    const reqs = playQuestion(s, T0, 'h', 1, true, always);
    expect(reqs).toEqual([
      { botPlayerId: 'bot', botUserId: 900, moment: 'loss', opponentUserId: 1, category: 'Science' },
    ]);
    const w = botMatch(1);
    expect(playQuestion(w, T0, 'bot', 1, true, always)[0]?.moment).toBe('win');
    // Later commits (e.g. someone reconnecting) do not repeat it.
    expect(botChatAfterCommit(w, join(w, 'h', 'Me', T0, 'a', 1).messages, always)).toBeNull();
  });

  it('queues with a 1.5-5s delay and only one line at a time', () => {
    const s = botMatch();
    const [req] = playQuestion(s, T0, 'h', 1, true, always);
    expect(req).toBeDefined();
    const now = T0 + 1000;
    const p = queueBotLine(s, req!, 'nice one', now, () => 0.5);
    expect(p?.dueAt).toBeGreaterThanOrEqual(now + BOT_CHAT_DELAY_MIN_MS);
    expect(p?.dueAt).toBeLessThanOrEqual(now + BOT_CHAT_DELAY_MAX_MS);
    expect(queueBotLine(s, req!, 'again', now, always)).toBeNull();
    // A second event while one waits is skipped outright.
    nextQuestion(s, now);
    botChatAfterCommit(s, [], always);
    expect(playQuestion(s, now, 'h', 1, true, always, 'q2')).toEqual([]);
    // A null line (nothing usable in the bank) queues nothing.
    const t = botMatch();
    const [r2] = playQuestion(t, T0, 'h', 1, true, always);
    expect(queueBotLine(t, r2!, null, T0, always)).toBeNull();
  });

  it('never delivers while chat is locked; defers to the next open moment, drops stale', () => {
    const s = botMatch();
    const [req] = playQuestion(s, T0, 'h', 1, true, always);
    const p = queueBotLine(s, req!, 'gg', T0, always)!;
    expect(botChatWake(s)).toBe(p.dueAt);
    expect(takeDueBotLine(s, p.dueAt - 1)).toBeNull();

    // A new question starts before it was due: locked, so no wake and no line.
    nextQuestion(s, T0);
    ask(s, T0 + 100, 'q2');
    expect(isChatLocked(s)).toBe(true);
    expect(botChatWake(s)).toBeNull();
    expect(takeDueBotLine(s, p.dueAt + 10)).toBeNull();
    expect(s.botChat?.pending).not.toBeNull();

    // Resolved again shortly after: goes out.
    buzz(s, 'h', p.dueAt + 20);
    applyJudgement(s, 'h', 'x', { directive: 'accept' }, p.dueAt + 30);
    expect(isChatLocked(s)).toBe(false);
    expect(botChatWake(s)).toBe(p.dueAt);
    expect(takeDueBotLine(s, p.dueAt + 40)).toEqual(p);
    expect(s.botChat?.sent).toBe(1);
    expect(botChatWake(s)).toBeNull();

    // A line that could not go out in time is dropped, not sent late.
    const t = botMatch();
    const [r2] = playQuestion(t, T0, 'h', 1, true, always);
    const p2 = queueBotLine(t, r2!, 'gg', T0, always)!;
    expect(takeDueBotLine(t, p2.dueAt + BOT_CHAT_MAX_LATE_MS + 1)).toBeNull();
    expect(t.botChat?.pending).toBeNull();
    expect(t.botChat?.sent).toBe(0);
  });

  it(`caps a match at ${BOT_CHAT_MAX_PER_MATCH} lines even when every roll hits`, () => {
    const s = botMatch(50);
    let now = T0;
    let delivered = 0;
    for (let i = 0; i < 20; i++) {
      const reqs = playQuestion(s, now, i % 2 ? 'h' : 'bot', 1, true, always, `q${i}`);
      for (const r of reqs) {
        const p = queueBotLine(s, r, `line ${i}`, now, always);
        if (p && takeDueBotLine(s, p.dueAt)) delivered += 1;
      }
      now += 60_000;
      nextQuestion(s, now);
      botChatAfterCommit(s, [], always);
    }
    expect(delivered).toBe(BOT_CHAT_MAX_PER_MATCH);
    expect(s.botChat?.sent).toBe(BOT_CHAT_MAX_PER_MATCH);
  });

  it('a missed roll fires nothing', () => {
    const s = botMatch();
    expect(playQuestion(s, T0, 'h', 1, true, never)).toEqual([]);
  });
});

describe('terms gate', () => {
  it('refuses room and side chat until the current Terms are accepted, before the mute and the lock', async () => {
    const s = matchRoom();
    join(s, 'p1', 'A', T0, 'a', 1);
    ask(s, T0);
    const store = fakeStore([
      actor(1, { tosVersion: null, chatMutedUntil: T0 + 1000 }),
      actor(2, { tosVersion: '2000-01-01' }),
    ]);
    for (const userId of [1, 2]) {
      const room = await sendRoomChat({ store, s, userId, body: 'hi', now: T0 + 10 });
      expect(room).toEqual({ ok: false, reply: { t: 'chatRejected', reason: 'terms' } });
      const side = await sendRoomChat({ store, s, userId, body: 'hi', now: T0 + 10, side: 'a' });
      expect(side).toEqual({ ok: false, reply: { t: 'chatRejected', reason: 'terms', side: 'a' } });
    }
    expect(store.messages).toHaveLength(0);
  });
});

describe('room side channel', () => {
  it('persists to room:<CODE>:<side> with the account username', async () => {
    const s = matchRoom();
    join(s, 'p1', 'Alias', T0, 'b', 1);
    const store = fakeStore([actor(1, { username: 'realname' })]);
    const res = await sendRoomChat({ store, s, userId: 1, body: 'go left', now: T0, side: 'b' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.message.channel).toBe(roomSideChannel('MTCH', 'b'));
      expect(res.message.channel).toBe('room:MTCH:b');
      expect(res.message.username).toBe('realname');
    }
  });

  it('shares the room lock, and rejections carry the side', async () => {
    const s = matchRoom();
    join(s, 'p1', 'A', T0, 'a', 1);
    ask(s, T0);
    const store = fakeStore([actor(1)]);
    const r = await sendRoomChat({ store, s, userId: 1, body: 'psst', now: T0 + 10, side: 'a' });
    expect(r).toEqual({ ok: false, reply: { t: 'chatRejected', reason: 'locked', side: 'a' } });
    const guest = await sendRoomChat({ store, s, userId: undefined, body: 'psst', now: T0 + 10, side: 'a' });
    expect(guest).toEqual({ ok: false, reply: { t: 'chatRejected', reason: 'signed_out', side: 'a' } });
    expect(store.messages).toHaveLength(0);
  });

  it('runs the same filter and rate limit as room chat (shared across channels)', async () => {
    const s = casualRoom();
    const store = fakeStore([actor(1)]);
    for (let i = 0; i < 5; i++) {
      const ok = await sendRoomChat({ store, s, userId: 1, body: `m${i}`, now: T0 + i, side: i % 2 ? 'a' : undefined });
      expect(ok.ok).toBe(true);
    }
    const limited = await sendRoomChat({ store, s, userId: 1, body: 'one more', now: T0 + 10, side: 'a' });
    expect(!limited.ok && limited.reply.reason).toBe('rate_limited');
    const empty = await sendRoomChat({ store, s, userId: 1, body: '  ', now: T0 + 20_000, side: 'a' });
    expect(!empty.ok && empty.reply.reason).toBe('empty');
  });

  it('delivers only to sockets on that side, still block-filtered', () => {
    const viewers = [
      { key: 'sender', userId: 1, side: 'a' as const },
      { key: 'teammate', userId: 2, side: 'a' as const },
      { key: 'blockedTeammate', userId: 3, side: 'a' as const, blocked: new Set([1]) },
      { key: 'opponent', userId: 4, side: 'b' as const },
      { key: 'spectator', userId: 5 },
      { key: 'guestOnA', side: 'a' as const },
    ];
    expect(sideChatRecipients(viewers, 'a', 1, new Set())).toEqual(['sender', 'teammate', 'guestOnA']);
    expect(sideChatRecipients(viewers, 'a', 1, new Set([2]))).toEqual(['sender', 'guestOnA']);
    expect(sideChatRecipients(viewers, 'b', 4, new Set())).toEqual(['opponent']);
  });

  it('sends side history on join only for a socket with a side, block-filtered', async () => {
    const store = fakeStore([actor(1), actor(2), actor(3)], [[1, 3]]);
    await store.insertMessage({ channel: 'room:ABCD:a', userId: 2, body: 'team a', createdAt: T0 - 1000 });
    await store.insertMessage({ channel: 'room:ABCD:a', userId: 3, body: 'blocked on a', createdAt: T0 - 900 });
    await store.insertMessage({ channel: 'room:ABCD:b', userId: 2, body: 'team b', createdAt: T0 - 800 });
    await store.insertMessage({ channel: 'room:ABCD', userId: 2, body: 'everyone', createdAt: T0 - 700 });

    const onA = await loadJoinChat(store, 'ABCD', 1, T0, 'a');
    expect(onA.history.map((m) => m.body)).toEqual(['everyone']);
    expect(onA.sideHistory?.map((m) => m.body)).toEqual(['team a']);

    const onB = await loadJoinChat(store, 'ABCD', 1, T0, 'b');
    expect(onB.sideHistory?.map((m) => m.body)).toEqual(['team b']);

    const noSide = await loadJoinChat(store, 'ABCD', 1, T0);
    expect(noSide.sideHistory).toBeNull();
  });

  it('bot lines only ever go to the main room channel', () => {
    // queueBotLine / takeDueBotLine carry no channel: room.ts posts them to
    // roomChannel(code). The side channel is reachable only via sendRoomChat
    // with a human socket's account.
    const s = botMatch();
    const line = queueBotLine(
      s,
      { botPlayerId: 'bot', botUserId: 900, moment: 'match_start' },
      'gl',
      T0,
      always,
    );
    expect(line).not.toBeNull();
    expect(Object.keys(line ?? {})).not.toContain('channel');
  });
});
