/**
 * /api/admin/chat/* against the real chatStore SQL (node:sqlite D1 shim).
 */

import { describe, expect, it } from 'vitest';
import { handleChat } from '../chatApi';
import { handleChatAdmin } from '../chatAdmin';
import { d1ChatStore } from '../chatStore';
import { muteUntil, PERMANENT_MUTE } from '../chatPolicy';
import { dmChannel } from '../chatTypes';
import { addUser, makeHarness, req, someBot, type Harness } from './chatTestDb';

async function admin(
  h: Harness,
  path: string,
  cookie: string | null,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const res = await handleChatAdmin(req(path, cookie, init), h.deps());
  if (!res) throw new Error(`unhandled ${path}`);
  return { status: res.status, body: await res.json() };
}

async function chat(h: Harness, path: string, cookie: string, body?: unknown) {
  const res = await handleChat(req(path, cookie, body === undefined ? {} : { body }), h.deps());
  return { status: res!.status, body: (await res!.json()) as any };
}

function setup() {
  const h = makeHarness();
  const mod = addUser(h, 'mod', { role: 'admin' });
  const alice = addUser(h, 'alice');
  const bob = addUser(h, 'bob');
  const reporters = [addUser(h, 'r1'), addUser(h, 'r2'), addUser(h, 'r3')];
  return { h, mod, alice, bob, reporters };
}

describe('gating', () => {
  it('401 signed out, 403 for non-admins on every endpoint', async () => {
    const { h, alice } = setup();
    const gets = [
      '/api/admin/chat/reports',
      '/api/admin/chat/mutes',
      '/api/admin/chat/users?q=a',
      '/api/admin/chat/dms?userId=1',
      '/api/admin/chat/dms/1/2',
    ];
    const posts = [
      '/api/admin/chat/reports/1/resolve',
      '/api/admin/chat/messages/1/delete',
      '/api/admin/chat/users/1/mute',
      '/api/admin/chat/users/1/unmute',
    ];
    for (const p of gets) {
      expect((await admin(h, p, null)).status).toBe(401);
      expect((await admin(h, p, alice.cookie)).status).toBe(403);
    }
    for (const p of posts) {
      expect((await admin(h, p, alice.cookie, { body: { action: 'delete', duration: '1h' } })).status).toBe(403);
    }
  });

  it('ignores paths outside /api/admin/chat/', async () => {
    const { h, mod } = setup();
    expect(await handleChatAdmin(req('/api/admin/protests', mod.cookie), h.deps())).toBeNull();
  });
});

describe('reports', () => {
  it('lists pending reports with context, reporters and DM participants', async () => {
    const { h, mod, alice, bob } = setup();
    for (let i = 1; i <= 3; i++) {
      h.now += 3_000;
      await chat(h, '/api/chat/dms', alice.cookie, { toUserId: bob.id, body: `line ${i}` });
    }
    const target = (await chat(h, '/api/chat/dms', bob.cookie, { toUserId: alice.id, body: 'rude' })).body.message;
    // bob answering opened the thread; alice reports bob's message.
    await chat(h, `/api/chat/messages/${target.id}/report`, alice.cookie, { reason: 'harassment', note: 'mean' });

    const r = await admin(h, '/api/admin/chat/reports?state=pending', mod.cookie);
    expect(r.status).toBe(200);
    expect(r.body.reports).toHaveLength(1);
    const rep = r.body.reports[0];
    expect(rep.message).toMatchObject({ id: target.id, body: 'rude', role: 'user', hiddenAt: null, deletedAt: null });
    expect(rep.context.map((m: { body: string }) => m.body)).toEqual(['line 1', 'line 2', 'line 3']);
    expect(rep.reporters).toEqual([{ username: 'alice', reason: 'harassment', note: 'mean', createdAt: h.now }]);
    expect(rep.count).toBe(1);
    expect(rep.channelUsers).toEqual(
      [alice.id, bob.id]
        .sort((x, y) => x - y)
        .map((userId) => ({ userId, username: userId === alice.id ? 'alice' : 'bob' })),
    );
  });

  it('channelUsers is empty for lobby reports', async () => {
    const { h, mod, alice, reporters } = setup();
    const m = (await chat(h, '/api/chat/lobby', alice.cookie, { body: 'hello' })).body.message;
    await chat(h, `/api/chat/messages/${m.id}/report`, reporters[0]!.cookie, { reason: 'spam' });
    const r = await admin(h, '/api/admin/chat/reports', mod.cookie);
    expect(r.body.reports[0].channelUsers).toEqual([]);
  });

  it('dismiss resolves and un-hides an auto-hidden message', async () => {
    const { h, mod, alice, reporters } = setup();
    const m = (await chat(h, '/api/chat/lobby', alice.cookie, { body: 'borderline' })).body.message;
    for (const r of reporters) await chat(h, `/api/chat/messages/${m.id}/report`, r.cookie, { reason: 'spam' });
    expect((await d1ChatStore(h.db).getMessage(m.id))!.hiddenAt).not.toBeNull();

    expect((await admin(h, `/api/admin/chat/reports/${m.id}/resolve`, mod.cookie, { body: { action: 'dismiss' } })).body)
      .toEqual({ ok: true });
    expect((await d1ChatStore(h.db).getMessage(m.id))!.hiddenAt).toBeNull();
    expect((await admin(h, '/api/admin/chat/reports', mod.cookie)).body.reports).toEqual([]);
    const resolved = (await admin(h, '/api/admin/chat/reports?state=resolved', mod.cookie)).body.reports;
    expect(resolved).toHaveLength(1);
    expect(resolved[0].count).toBe(3);
  });

  it('delete removes the message and announces it', async () => {
    const { h, mod, alice, reporters } = setup();
    const m = (await chat(h, '/api/chat/lobby', alice.cookie, { body: 'bad' })).body.message;
    await chat(h, `/api/chat/messages/${m.id}/report`, reporters[0]!.cookie, { reason: 'spam' });
    h.hub.clear();
    await admin(h, `/api/admin/chat/reports/${m.id}/resolve`, mod.cookie, { body: { action: 'delete' } });
    expect((await d1ChatStore(h.db).getMessage(m.id))!.deletedAt).toBe(h.now);
    expect(h.hub.published).toEqual([{ targets: 'lobby', event: { t: 'deleted', channel: 'lobby', messageId: m.id } }]);
    expect((await chat(h, '/api/chat/lobby', alice.cookie)).body.messages).toEqual([]);
  });

  it("action 'mute' mutes the sender, deletes the message and closes the report", async () => {
    const { h, mod, alice, reporters } = setup();
    const m = (await chat(h, '/api/chat/lobby', alice.cookie, { body: 'bad again' })).body.message;
    await chat(h, `/api/chat/messages/${m.id}/report`, reporters[0]!.cookie, { reason: 'harassment' });
    h.hub.clear();

    const bad = await admin(h, `/api/admin/chat/reports/${m.id}/resolve`, mod.cookie, {
      body: { action: 'mute', duration: '2h' },
    });
    expect(bad.status).toBe(400);

    const r = await admin(h, `/api/admin/chat/reports/${m.id}/resolve`, mod.cookie, {
      body: { action: 'mute', duration: '24h' },
    });
    expect(r.body).toEqual({ ok: true, mutedUntil: muteUntil('24h', h.now) });
    expect((await d1ChatStore(h.db).getActor(alice.id))!.chatMutedUntil).toBe(muteUntil('24h', h.now));
    expect((await d1ChatStore(h.db).getMessage(m.id))!.deletedAt).toBe(h.now);
    expect((await admin(h, '/api/admin/chat/reports', mod.cookie)).body.reports).toEqual([]);
    const res = h.raw.prepare('SELECT resolution FROM chat_reports WHERE message_id = ?').get(m.id) as {
      resolution: string;
    };
    expect(res.resolution).toBe('muted');
    expect(h.hub.published).toContainEqual({ targets: [alice.id], event: { t: 'muted', until: muteUntil('24h', h.now) } });
    expect((await chat(h, '/api/chat/lobby', alice.cookie, { body: 'let me talk' })).body.reason).toBe('muted');
  });

  it('room messages are removed through the Room DO', async () => {
    const { h, mod, alice } = setup();
    const m = await d1ChatStore(h.db).insertMessage({ channel: 'room:QWER', userId: alice.id, body: 'x', createdAt: h.now });
    await admin(h, `/api/admin/chat/messages/${m.id}/delete`, mod.cookie, { body: {} });
    expect(h.rooms.deleted).toEqual([{ code: 'QWER', messageId: m.id }]);
  });
});

describe('mutes', () => {
  it('mute / list / unmute', async () => {
    const { h, mod, alice, bob } = setup();
    await admin(h, `/api/admin/chat/users/${alice.id}/mute`, mod.cookie, { body: { duration: 'perm' } });
    await admin(h, `/api/admin/chat/users/${bob.id}/mute`, mod.cookie, { body: { duration: '1h' } });
    const list = (await admin(h, '/api/admin/chat/mutes', mod.cookie)).body.users;
    expect(list).toEqual([
      { userId: alice.id, username: 'alice', mutedUntil: PERMANENT_MUTE },
      { userId: bob.id, username: 'bob', mutedUntil: muteUntil('1h', h.now) },
    ]);
    expect(typeof list[1].mutedUntil).toBe('number');
    await admin(h, `/api/admin/chat/users/${alice.id}/unmute`, mod.cookie, { body: {} });
    expect((await admin(h, '/api/admin/chat/mutes', mod.cookie)).body.users.map((u: { userId: number }) => u.userId))
      .toEqual([bob.id]);
    expect(h.hub.published).toContainEqual({ targets: [alice.id], event: { t: 'muted', until: null } });
    expect((await admin(h, '/api/admin/chat/users/99999/mute', mod.cookie, { body: { duration: '1h' } })).status).toBe(404);
  });
});

describe('users and DMs', () => {
  it('user search exposes role to admins (bots included)', async () => {
    const { h, mod } = setup();
    const bot = someBot(h);
    const r = await admin(h, `/api/admin/chat/users?q=${encodeURIComponent(bot.username)}`, mod.cookie);
    expect(r.body.users).toContainEqual({ userId: bot.id, username: bot.username, role: 'bot' });
  });

  it('lists a user\'s threads and pages a DM oldest -> newest, 50 at a time, incl. shadow messages', async () => {
    const { h, mod, alice } = setup();
    const bot = someBot(h);
    const store = d1ChatStore(h.db);
    await chat(h, '/api/chat/dms', alice.cookie, { toUserId: bot.id, body: 'hi bot' });
    const channel = dmChannel(alice.id, bot.id);
    for (let i = 0; i < 60; i++) {
      await store.insertMessage({ channel, userId: alice.id, body: `m${i}`, createdAt: h.now + i, shadow: i === 59 });
    }
    const threads = (await admin(h, `/api/admin/chat/dms?userId=${alice.id}`, mod.cookie)).body.threads;
    expect(threads).toEqual([
      {
        peerId: bot.id,
        peerUsername: bot.username,
        status: 'request',
        suppressed: true,
        lastMessageAt: h.now + 59,
        count: 61,
      },
    ]);

    const page = (await admin(h, `/api/admin/chat/dms/${bot.id}/${alice.id}`, mod.cookie)).body.messages;
    expect(page).toHaveLength(50);
    expect(page[0].body).toBe('m10');
    expect(page[49]).toMatchObject({ body: 'm59', shadow: true, role: 'user' });
    const ids = page.map((m: { id: number }) => m.id);
    expect([...ids].sort((x: number, y: number) => x - y)).toEqual(ids);

    const older = (await admin(h, `/api/admin/chat/dms/${alice.id}/${bot.id}?before=${ids[0]}`, mod.cookie)).body
      .messages;
    expect(older.map((m: { body: string }) => m.body)).toEqual([
      'hi bot',
      ...Array.from({ length: 10 }, (_, i) => `m${i}`),
    ]);
    expect((await admin(h, `/api/admin/chat/dms`, mod.cookie)).status).toBe(400);
  });
});
