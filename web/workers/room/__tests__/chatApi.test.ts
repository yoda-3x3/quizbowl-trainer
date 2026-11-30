/**
 * /api/chat/* against the real chatStore SQL (node:sqlite D1 shim with every
 * migration applied, including migration 0011's bot accounts).
 */

import { describe, expect, it } from 'vitest';
import { handleChat, REQUEST_CAP_ERROR } from '../chatApi';
import { d1ChatStore } from '../chatStore';
import { PERMANENT_MUTE, RATE_SHORT_MAX } from '../chatPolicy';
import { dmChannel } from '../chatTypes';
import { addUser, DAY, makeHarness, req, someBot, T0, type Harness } from './chatTestDb';

const SLUR = 'f4gg0t';

async function call(
  h: Harness,
  path: string,
  cookie: string | null,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const res = await handleChat(req(path, cookie, init), h.deps());
  if (!res) throw new Error(`unhandled ${path}`);
  return { status: res.status, body: await res.json() };
}

/** Advance the clock so successive sends never trip the rate limiter. */
function tick(h: Harness, ms = 3_000): void {
  h.now += ms;
}

/**
 * Strips what legitimately differs between two senders / peers (ids,
 * timestamps, usernames, channel names) so bodies can be compared exactly.
 */
function normalize(v: unknown, names: Record<string, string>): unknown {
  if (Array.isArray(v)) return v.map((x) => normalize(x, names));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (['id', 'userId', 'peerId', 'messageId', 'createdAt'].includes(k) && typeof x === 'number') out[k] = '#';
      else out[k] = normalize(x, names);
    }
    return out;
  }
  if (typeof v === 'string') {
    if (/^dm:\d+:\d+$/.test(v)) return '<dm>';
    return names[v] ?? v;
  }
  return v;
}

function hasKeyDeep(v: unknown, key: string): boolean {
  if (Array.isArray(v)) return v.some((x) => hasKeyDeep(x, key));
  if (v && typeof v === 'object') {
    return Object.entries(v).some(([k, x]) => k === key || hasKeyDeep(x, key));
  }
  return false;
}

describe('auth', () => {
  it('401s when signed out', async () => {
    const h = makeHarness();
    for (const p of ['/api/chat/me', '/api/chat/lobby', '/api/chat/dms', '/api/chat/friends']) {
      expect((await call(h, p, null)).status).toBe(401);
    }
    expect((await call(h, '/api/chat/lobby', null, { body: { body: 'hi' } })).status).toBe(401);
  });
});

describe('send pipeline order', () => {
  it('checks mute before the filter, the filter before the rate limit', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    // Fill the short rate window.
    for (let i = 0; i < RATE_SHORT_MAX; i++) {
      expect((await call(h, '/api/chat/lobby', a.cookie, { body: { body: `hello ${i}` } })).status).toBe(200);
    }
    // Rate-limited AND blocked language -> the filter answers first.
    const r1 = await call(h, '/api/chat/lobby', a.cookie, { body: { body: SLUR } });
    expect(r1.status).toBe(400);
    expect(r1.body.reason).toBe('blocked_language');
    // Clean body -> now the rate limiter answers.
    const r2 = await call(h, '/api/chat/lobby', a.cookie, { body: { body: 'one more' } });
    expect(r2.status).toBe(429);
    expect(r2.body.reason).toBe('rate_limited');
    expect(r2.body.retryAfterMs).toBeGreaterThan(0);
    // Muted -> mute answers before everything, even an empty body.
    await d1ChatStore(h.db).setMute(a.id, h.now + DAY);
    const r3 = await call(h, '/api/chat/lobby', a.cookie, { body: { body: '' } });
    expect(r3.status).toBe(403);
    expect(r3.body).toMatchObject({ reason: 'muted', until: h.now + DAY });
  });

  it('rate limit counts messages across all channels and rejects duplicates', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    for (let i = 0; i < 3; i++) {
      await call(h, '/api/chat/lobby', a.cookie, { body: { body: `lobby ${i}` } });
    }
    await call(h, '/api/chat/dms', a.cookie, { body: { toUserId: b.id, body: 'dm 1' } });
    await call(h, '/api/chat/dms', a.cookie, { body: { toUserId: b.id, body: 'dm 2' } });
    const r = await call(h, '/api/chat/lobby', a.cookie, { body: { body: 'sixth' } });
    expect(r.body.reason).toBe('rate_limited');

    tick(h, 15_000);
    const d = await call(h, '/api/chat/lobby', a.cookie, { body: { body: 'LOBBY 2' } });
    expect(d.status).toBe(429);
    expect(d.body.reason).toBe('duplicate');
  });

  it('24h account-age gate applies to the lobby only, not DMs', async () => {
    const h = makeHarness();
    const fresh = addUser(h, 'newbie', { createdAt: T0 - 60_000 });
    const b = addUser(h, 'bob');
    const lobby = await call(h, '/api/chat/lobby', fresh.cookie, { body: { body: 'hi all' } });
    expect(lobby.status).toBe(403);
    expect(lobby.body.reason).toBe('too_new');
    const dm = await call(h, '/api/chat/dms', fresh.cookie, { body: { to: 'bob', body: 'hi bob' } });
    expect(dm.status).toBe(200);
    const me = await call(h, '/api/chat/me', fresh.cookie);
    expect(me.body.canPost.lobby.ok).toBe(false);
    expect(me.body.canPost.dm.ok).toBe(true);
    void b;
  });

  it('a mute blocks every surface and is reported in /me', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    addUser(h, 'bob');
    await d1ChatStore(h.db).setMute(a.id, PERMANENT_MUTE);
    expect((await call(h, '/api/chat/lobby', a.cookie, { body: { body: 'x' } })).body.reason).toBe('muted');
    expect((await call(h, '/api/chat/dms', a.cookie, { body: { to: 'bob', body: 'x' } })).body.reason).toBe('muted');
    expect((await call(h, '/api/chat/me', a.cookie)).body.mutedUntil).toBe(PERMANENT_MUTE);
  });

  it('lobby posts fan out to the hub and come back in the lobby list', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const r = await call(h, '/api/chat/lobby', a.cookie, { body: { body: '  hello  ' } });
    expect(r.body.message).toMatchObject({ channel: 'lobby', userId: a.id, username: 'alice', body: 'hello' });
    expect(h.hub.published).toEqual([{ targets: 'lobby', event: { t: 'message', message: r.body.message } }]);
    const list = await call(h, '/api/chat/lobby', a.cookie);
    expect(list.body.messages.map((m: { body: string }) => m.body)).toEqual(['hello']);
  });
});

describe('message requests', () => {
  it('caps the requester at 3 messages until accepted', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    for (let i = 1; i <= 3; i++) {
      tick(h);
      const r = await call(h, '/api/chat/dms', a.cookie, { body: { to: 'bob', body: `msg ${i}` } });
      expect(r.status).toBe(200);
      expect(r.body.thread.status).toBe('request');
    }
    tick(h);
    const fourth = await call(h, '/api/chat/dms', a.cookie, { body: { to: 'bob', body: 'msg 4' } });
    expect(fourth.status).toBe(409);
    expect(fourth.body).toEqual({ error: REQUEST_CAP_ERROR });

    const reqs = await call(h, '/api/chat/requests', b.cookie);
    expect(reqs.body.messageRequests).toEqual([
      { userId: a.id, username: 'alice', preview: 'msg 3', createdAt: expect.any(Number) },
    ]);
    expect((await call(h, `/api/chat/requests/${a.id}/accept`, b.cookie, { body: {} })).status).toBe(200);
    tick(h);
    const after = await call(h, '/api/chat/dms', a.cookie, { body: { to: 'bob', body: 'msg 4' } });
    expect(after.status).toBe(200);
    expect(after.body.thread.status).toBe('open');
  });

  it('a decline keeps the requester at "Request sent"', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    await call(h, '/api/chat/dms', a.cookie, { body: { to: 'bob', body: 'hey' } });
    expect((await call(h, `/api/chat/requests/${a.id}/decline`, b.cookie, { body: {} })).status).toBe(200);
    expect((await call(h, '/api/chat/requests', b.cookie)).body.messageRequests).toEqual([]);
    const mine = await call(h, '/api/chat/dms', a.cookie);
    expect(mine.body.threads[0].status).toBe('request');
  });

  it('friends DM directly and mutual friend requests accept', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    expect((await call(h, '/api/chat/friends', a.cookie, { body: { username: 'bob' } })).body).toEqual({ status: 'sent' });
    expect((await call(h, '/api/chat/friends', b.cookie, { body: { username: 'alice' } })).body).toEqual({
      status: 'accepted',
    });
    const r = await call(h, '/api/chat/dms', a.cookie, { body: { toUserId: b.id, body: 'yo' } });
    expect(r.body.thread.status).toBe('open');
    expect(h.hub.published.at(-1)).toEqual({ targets: [a.id, b.id], event: { t: 'message', message: r.body.message } });
  });

  it('unread counts come from chat_reads', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    await call(h, '/api/chat/friends', a.cookie, { body: { username: 'bob' } });
    await call(h, `/api/chat/friends/${a.id}/accept`, b.cookie, { body: {} });
    await call(h, '/api/chat/dms', b.cookie, { body: { toUserId: a.id, body: 'one' } });
    tick(h);
    const second = await call(h, '/api/chat/dms', b.cookie, { body: { toUserId: a.id, body: 'two' } });
    expect((await call(h, '/api/chat/me', a.cookie)).body.unread.dms).toBe(2);
    expect((await call(h, '/api/chat/dms', a.cookie)).body.threads[0].unread).toBe(2);
    await call(h, `/api/chat/dms/${b.id}/read`, a.cookie, { body: { lastId: second.body.message.id } });
    expect((await call(h, '/api/chat/me', a.cookie)).body.unread.dms).toBe(0);
  });
});

describe('bot invisibility', () => {
  it('a bot looks exactly like a person who never answers (and like nobody-policy / blocked peers)', async () => {
    const h = makeHarness();
    const bot = someBot(h);
    const human = addUser(h, 'quiet_human');
    addUser(h, 'private_person', { dmPolicy: 'nobody' });
    const blocker = addUser(h, 'blocker_person');

    const senders = {
      toBot: { ...addUser(h, 'sender_one'), peer: bot.username },
      toHuman: { ...addUser(h, 'sender_two'), peer: 'quiet_human' },
      toNobody: { ...addUser(h, 'sender_three'), peer: 'private_person' },
      toBlocker: { ...addUser(h, 'sender_four'), peer: 'blocker_person' },
    };
    // A silent block in the other direction.
    await d1ChatStore(h.db).addBlock(blocker.id, senders.toBlocker.id, h.now);

    type Run = Array<{ step: string; status: number; body: unknown }>;
    const runs: Record<string, Run> = {};
    for (const [key, s] of Object.entries(senders)) {
      const names: Record<string, string> = { [s.peer]: '<peer>' };
      const meName = String((await d1ChatStore(h.db).getActor(s.id))?.username);
      names[meName] = '<me>';
      const run: Run = [];
      const rec = (step: string, r: { status: number; body: unknown }) => {
        run.push({ step, status: r.status, body: normalize(r.body, names) });
        expect(hasKeyDeep(r.body, 'role')).toBe(false);
        expect(hasKeyDeep(r.body, 'isBot')).toBe(false);
        expect(hasKeyDeep(r.body, 'suppressed')).toBe(false);
      };
      rec('friend', await call(h, '/api/chat/friends', s.cookie, { body: { username: s.peer } }));
      rec('friend again', await call(h, '/api/chat/friends', s.cookie, { body: { username: s.peer } }));
      for (let i = 1; i <= 4; i++) {
        tick(h);
        rec(`dm ${i}`, await call(h, '/api/chat/dms', s.cookie, { body: { to: s.peer, body: `hello there ${i}` } }));
      }
      rec('dms', await call(h, '/api/chat/dms', s.cookie));
      const peerId = (await d1ChatStore(h.db).findUserByName(s.peer))!.id;
      rec('thread', await call(h, `/api/chat/dms/${peerId}`, s.cookie));
      rec('friends', await call(h, '/api/chat/friends', s.cookie));
      rec('requests', await call(h, '/api/chat/requests', s.cookie));
      rec('me', await call(h, '/api/chat/me', s.cookie));
      runs[key] = run;
    }

    expect(runs.toBot).toEqual(runs.toHuman);
    expect(runs.toNobody).toEqual(runs.toHuman);
    expect(runs.toBlocker).toEqual(runs.toHuman);

    // Spot-check the shape everyone got.
    const human_ = runs.toHuman!;
    expect(human_.find((r) => r.step === 'friend')).toEqual({ step: 'friend', status: 200, body: { status: 'sent' } });
    expect(human_.find((r) => r.step === 'dm 4')).toEqual({
      step: 'dm 4',
      status: 409,
      body: { error: REQUEST_CAP_ERROR },
    });
    expect((human_.find((r) => r.step === 'friends')!.body as any).outgoing).toEqual([
      { userId: '#', username: '<peer>' },
    ]);
    expect((human_.find((r) => r.step === 'dms')!.body as any).threads).toHaveLength(1);

    // The real human does see both requests; the others never do.
    const seen = await call(h, '/api/chat/requests', human.cookie);
    expect(seen.body.friendRequests.map((r: { username: string }) => r.username)).toEqual(['sender_two']);
    expect(seen.body.messageRequests.map((r: { username: string }) => r.username)).toEqual(['sender_two']);
    for (const who of ['private_person', 'blocker_person']) {
      const u = await d1ChatStore(h.db).findUserByName(who);
      const cookie = `session=tok_${who}_${u!.id}`;
      const r = await call(h, '/api/chat/requests', cookie);
      expect(r.body.messageRequests).toEqual([]);
    }
  });

  it('username lookups find bots like anyone else', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const bot = someBot(h, 3);
    const r = await call(h, '/api/chat/dms', a.cookie, { body: { to: bot.username, body: 'hi' } });
    expect(r.status).toBe(200);
    expect((await call(h, '/api/chat/dms', a.cookie, { body: { to: 'nobody_here_xyz', body: 'hi' } })).status).toBe(404);
  });
});

describe('blocks', () => {
  it('DMs across a block become shadow messages the recipient never sees', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    await call(h, '/api/chat/friends', a.cookie, { body: { username: 'bob' } });
    await call(h, `/api/chat/friends/${a.id}/accept`, b.cookie, { body: {} });
    await call(h, '/api/chat/dms', a.cookie, { body: { toUserId: b.id, body: 'before block' } });

    expect((await call(h, '/api/chat/blocks', b.cookie, { body: { userId: a.id } })).body).toEqual({ ok: true });
    expect((await call(h, '/api/chat/friends', b.cookie)).body.friends).toEqual([]);
    h.hub.clear();

    tick(h);
    const sent = await call(h, '/api/chat/dms', a.cookie, { body: { toUserId: b.id, body: 'after block' } });
    expect(sent.status).toBe(200);
    expect(h.hub.published).toEqual([{ targets: [a.id], event: { t: 'message', message: sent.body.message } }]);

    const aView = await call(h, `/api/chat/dms/${b.id}`, a.cookie);
    expect(aView.body.messages.map((m: { body: string }) => m.body)).toEqual(['before block', 'after block']);
    const bView = await call(h, `/api/chat/dms/${a.id}`, b.cookie);
    expect(bView.body.messages.map((m: { body: string }) => m.body)).toEqual(['before block']);
    const row = h.raw.prepare('SELECT shadow FROM chat_messages WHERE id = ?').get(sent.body.message.id) as {
      shadow: number;
    };
    expect(row.shadow).toBe(1);
  });

  it('lobby messages from a blocked peer are excluded per viewer (list + hub exclude)', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    const c = addUser(h, 'carol');
    await call(h, '/api/chat/blocks', b.cookie, { body: { userId: a.id } });
    h.hub.clear();
    const posted = await call(h, '/api/chat/lobby', a.cookie, { body: { body: 'hi lobby' } });
    expect(h.hub.published).toEqual([
      { targets: 'lobby', exclude: [b.id], event: { t: 'message', message: posted.body.message } },
    ]);
    expect((await call(h, '/api/chat/lobby', b.cookie)).body.messages).toEqual([]);
    expect((await call(h, '/api/chat/lobby', c.cookie)).body.messages).toHaveLength(1);
    expect((await call(h, '/api/chat/blocks', b.cookie)).body.blocks).toEqual([{ userId: a.id, username: 'alice' }]);
    await call(h, `/api/chat/blocks/${a.id}/remove`, b.cookie, { body: {} });
    expect((await call(h, '/api/chat/lobby', b.cookie)).body.messages).toHaveLength(1);
  });
});

describe('reports', () => {
  it('hides a lobby message at 3 distinct reporters and tells the hub', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const rs = [addUser(h, 'r1'), addUser(h, 'r2'), addUser(h, 'r3')];
    const m = (await call(h, '/api/chat/lobby', a.cookie, { body: { body: 'spam spam' } })).body.message;
    h.hub.clear();
    const report = (cookie: string) =>
      call(h, `/api/chat/messages/${m.id}/report`, cookie, { body: { reason: 'spam' } });

    expect((await report(rs[0]!.cookie)).body).toEqual({ ok: true });
    expect((await report(rs[0]!.cookie)).body).toEqual({ ok: true }); // same reporter twice
    await report(rs[1]!.cookie);
    expect((await call(h, '/api/chat/lobby', a.cookie)).body.messages).toHaveLength(1);
    expect(h.hub.published).toEqual([]);

    await report(rs[2]!.cookie);
    expect((await call(h, '/api/chat/lobby', a.cookie)).body.messages).toHaveLength(0);
    expect(h.hub.published).toEqual([
      { targets: 'lobby', event: { t: 'deleted', channel: 'lobby', messageId: m.id } },
    ]);
  });

  it('auto-hide of a room message goes through the Room DO', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const rs = [addUser(h, 'r1'), addUser(h, 'r2'), addUser(h, 'r3')];
    const m = await d1ChatStore(h.db).insertMessage({ channel: 'room:ABCD', userId: a.id, body: 'x', createdAt: h.now });
    for (const r of rs) await call(h, `/api/chat/messages/${m.id}/report`, r.cookie, { body: { reason: 'harassment' } });
    expect(h.rooms.deleted).toEqual([{ code: 'ABCD', messageId: m.id }]);
    expect(h.hub.published).toEqual([]);
  });

  it('only DM participants can report a DM, and never their own message', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    const c = addUser(h, 'carol');
    const m = (await call(h, '/api/chat/dms', a.cookie, { body: { toUserId: b.id, body: 'hey' } })).body.message;
    expect((await call(h, `/api/chat/messages/${m.id}/report`, c.cookie, { body: { reason: 'spam' } })).status).toBe(404);
    expect((await call(h, `/api/chat/messages/${m.id}/report`, a.cookie, { body: { reason: 'spam' } })).status).toBe(400);
    expect((await call(h, `/api/chat/messages/${m.id}/report`, b.cookie, { body: { reason: 'nope' } })).status).toBe(400);
    expect((await call(h, `/api/chat/messages/${m.id}/report`, b.cookie, { body: { reason: 'spam' } })).status).toBe(200);
    expect(dmChannel(a.id, b.id)).toBe(m.channel);
  });
});

describe('settings', () => {
  it('stores dm policy', async () => {
    const h = makeHarness();
    const a = addUser(h, 'alice');
    expect((await call(h, '/api/chat/settings', a.cookie, { body: { dmPolicy: 'nobody' } })).status).toBe(200);
    expect((await call(h, '/api/chat/me', a.cookie)).body.dmPolicy).toBe('nobody');
    expect((await call(h, '/api/chat/settings', a.cookie, { body: { dmPolicy: 'friends' } })).status).toBe(400);
  });
});
