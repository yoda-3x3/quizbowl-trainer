/**
 * Group chats, team chats, the Terms of Service gate, and the admin group /
 * channel endpoints, against the real chatStore SQL (node:sqlite D1 shim
 * with every migration applied).
 */

import { describe, expect, it } from 'vitest';
import { handleChat } from '../chatApi';
import { handleChatAdmin } from '../chatAdmin';
import { canPost } from '../chatPolicy';
import { d1ChatStore, LONG_RETENTION_MS, ROOM_RETENTION_MS } from '../chatStore';
import { GROUP_MAX_MEMBERS, type HubPublish } from '../chatTypes';
import {
  addTeam,
  addUser,
  befriend,
  DAY,
  makeHarness,
  req,
  setTeam,
  someBot,
  T0,
  type Harness,
} from './chatTestDb';

const SLUR = 'f4gg0t';
const TERMS_ERROR = 'Accept the updated Terms of Service to chat.';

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

async function admin(h: Harness, path: string, cookie: string | null): Promise<{ status: number; body: any }> {
  const res = await handleChatAdmin(req(path, cookie), h.deps());
  if (!res) throw new Error(`unhandled ${path}`);
  return { status: res.status, body: await res.json() };
}

function tick(h: Harness, ms = 3_000): void {
  h.now += ms;
}

function hasKeyDeep(v: unknown, key: string): boolean {
  if (Array.isArray(v)) return v.some((x) => hasKeyDeep(x, key));
  if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => k === key || hasKeyDeep(x, key));
  return false;
}

/** Owner alice, friends bob + carol; dave is no one's friend. */
function setup() {
  const h = makeHarness();
  const alice = addUser(h, 'alice');
  const bob = addUser(h, 'bob');
  const carol = addUser(h, 'carol');
  const dave = addUser(h, 'dave');
  befriend(h, alice.id, bob.id);
  befriend(h, alice.id, carol.id);
  return { h, alice, bob, carol, dave };
}

async function createGroup(h: Harness, cookie: string, memberIds: number[], name = 'Study crew') {
  const r = await call(h, '/api/chat/groups', cookie, { body: { name, memberIds } });
  expect(r.status).toBe(200);
  return r.body.group as { channel: string; id: number; ownerId: number; memberCount: number };
}

const groupEvents = (h: Harness) => h.hub.published.filter((p) => p.event.t === 'groups');
const targetsOf = (p: HubPublish | undefined) => (p && Array.isArray(p.targets) ? [...p.targets].sort() : p?.targets);

// ---------------------------------------------------------------------------

describe('terms gate', () => {
  it('refuses every post surface and friend requests with reason terms (403)', async () => {
    const { h, alice, bob } = setup();
    const stale = addUser(h, 'stale', { tosVersion: '2000-01-01' });
    const never = addUser(h, 'never', { tosVersion: null });
    befriend(h, stale.id, alice.id);
    const g = await createGroup(h, alice.cookie, [bob.id]);
    // Put stale into the group and onto a team so membership isn't the reason.
    h.raw
      .prepare("INSERT INTO chat_group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)")
      .run(g.id, stale.id, T0);
    const team = addTeam(h, 'Testville Prep');
    setTeam(h, stale.id, team);

    for (const u of [stale, never]) {
      const sends: Array<[string, unknown]> = [
        ['/api/chat/lobby', { body: 'hi' }],
        ['/api/chat/dms', { toUserId: bob.id, body: 'hi' }],
        ['/api/chat/friends', { userId: bob.id }],
      ];
      if (u === stale) {
        sends.push([`/api/chat/groups/${g.channel}/messages`, { body: 'hi' }]);
        sends.push([`/api/chat/groups/team:${team}/messages`, { body: 'hi' }]);
      }
      for (const [path, body] of sends) {
        const r = await call(h, path, u.cookie, { body });
        expect(r.status, path).toBe(403);
        expect(r.body, path).toEqual({ error: TERMS_ERROR, reason: 'terms' });
      }
    }
    const count = h.raw.prepare('SELECT COUNT(*) AS c FROM chat_messages').get() as { c: number };
    expect(Number(count.c)).toBe(0);
    expect(h.raw.prepare('SELECT COUNT(*) AS c FROM friendships WHERE user_a = ? OR user_b = ?').get(never.id, never.id))
      .toEqual({ c: 0 });
  });

  it('comes before the mute and the 24h gate, and admins are not exempt', async () => {
    const h = makeHarness();
    const newbie = addUser(h, 'newbie', { tosVersion: null, createdAt: T0 - 1000 });
    h.raw.prepare('UPDATE users SET chat_muted_until = ? WHERE id = ?').run(T0 + DAY, newbie.id);
    const r = await call(h, '/api/chat/lobby', newbie.cookie, { body: { body: 'hi' } });
    expect(r.body.reason).toBe('terms');
    const mod = addUser(h, 'mod', { role: 'admin', tosVersion: null });
    expect((await call(h, '/api/chat/lobby', mod.cookie, { body: { body: 'hi' } })).body.reason).toBe('terms');
  });

  it('is reflected in ChatMe.canPost', async () => {
    const h = makeHarness();
    const ok = addUser(h, 'ok');
    const stale = addUser(h, 'stale', { tosVersion: null });
    const me = (await call(h, '/api/chat/me', stale.cookie)).body;
    for (const k of ['lobby', 'room', 'dm']) expect(me.canPost[k]).toEqual({ ok: false, reason: 'terms' });
    const good = (await call(h, '/api/chat/me', ok.cookie)).body;
    for (const k of ['lobby', 'room', 'dm']) expect(good.canPost[k]).toEqual({ ok: true });
  });

  it('bots are exempt (their lines are server-generated)', async () => {
    const h = makeHarness();
    const bot = someBot(h);
    const actor = await d1ChatStore(h.db).getActor(bot.id);
    expect(canPost({ ...actor!, tosVersion: null }, 'lobby', h.now)).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------------------

describe('group CRUD and permissions', () => {
  it('creates a group of friends; owner + members see it, outsiders get 404', async () => {
    const { h, alice, bob, carol, dave } = setup();
    const g = await createGroup(h, alice.cookie, [bob.id, carol.id, bob.id, alice.id]);
    expect(g).toMatchObject({ kind: 'group', ownerId: alice.id, memberCount: 3, name: 'Study crew', unread: 0 });
    expect(g.channel).toBe(`group:${g.id}`);
    expect(targetsOf(groupEvents(h)[0])).toEqual([alice.id, bob.id, carol.id].sort());

    for (const u of [alice, bob, carol]) {
      const list = (await call(h, '/api/chat/groups', u.cookie)).body.groups;
      expect(list.map((x: any) => x.channel)).toEqual([g.channel]);
    }
    expect((await call(h, '/api/chat/groups', dave.cookie)).body.groups).toEqual([]);

    const view = await call(h, `/api/chat/groups/${g.channel}`, bob.cookie);
    expect(view.status).toBe(200);
    expect(view.body.members).toEqual([
      { userId: alice.id, username: 'alice', role: 'owner' },
      { userId: bob.id, username: 'bob', role: 'member' },
      { userId: carol.id, username: 'carol', role: 'member' },
    ]);
    expect(view.body.messages).toEqual([]);

    // Outsider: 404 on everything, same as a group that doesn't exist.
    for (const ch of [g.channel, 'group:9999']) {
      expect((await call(h, `/api/chat/groups/${ch}`, dave.cookie)).status).toBe(404);
      expect((await call(h, `/api/chat/groups/${ch}/messages`, dave.cookie, { body: { body: 'hi' } })).status).toBe(404);
      expect((await call(h, `/api/chat/groups/${ch}/read`, dave.cookie, { body: { lastId: 1 } })).status).toBe(404);
      expect((await call(h, `/api/chat/groups/${ch}/rename`, dave.cookie, { body: { name: 'x' } })).status).toBe(404);
      expect((await call(h, `/api/chat/groups/${ch}/leave`, dave.cookie, { body: {} })).status).toBe(404);
    }
    // Percent-encoded channel segment works too.
    expect((await call(h, `/api/chat/groups/group%3A${g.id}`, bob.cookie)).status).toBe(200);
  });

  it('only accepts friends (a bot is refused exactly like any non-friend)', async () => {
    const { h, alice, bob, dave } = setup();
    const bot = someBot(h);
    const r1 = await call(h, '/api/chat/groups', alice.cookie, { body: { name: 'x', memberIds: [bob.id, dave.id] } });
    const r2 = await call(h, '/api/chat/groups', alice.cookie, { body: { name: 'x', memberIds: [bob.id, bot.id] } });
    expect(r1.status).toBe(400);
    expect(r2).toEqual(r1);
    // A pending (unaccepted) friend request doesn't count either.
    await call(h, '/api/chat/friends', alice.cookie, { body: { userId: dave.id } });
    expect((await call(h, '/api/chat/groups', alice.cookie, { body: { name: 'x', memberIds: [dave.id] } })).status).toBe(400);
    expect(h.raw.prepare('SELECT COUNT(*) AS c FROM chat_groups').get()).toEqual({ c: 0 });

    const g = await createGroup(h, alice.cookie, [bob.id]);
    const add1 = await call(h, `/api/chat/groups/${g.channel}/members`, alice.cookie, { body: { userId: dave.id } });
    const add2 = await call(h, `/api/chat/groups/${g.channel}/members`, alice.cookie, { body: { userId: bot.id } });
    expect(add1.status).toBe(400);
    expect(add2).toEqual(add1);
  });

  it(`caps groups at ${GROUP_MAX_MEMBERS} members including the owner`, async () => {
    const h = makeHarness();
    const owner = addUser(h, 'owner');
    const friends = Array.from({ length: GROUP_MAX_MEMBERS }, (_, i) => addUser(h, `f${i}`));
    for (const f of friends) befriend(h, owner.id, f.id);
    const ids = friends.map((f) => f.id);
    const tooMany = await call(h, '/api/chat/groups', owner.cookie, { body: { name: 'big', memberIds: ids } });
    expect(tooMany.status).toBe(400);
    const g = await createGroup(h, owner.cookie, ids.slice(0, GROUP_MAX_MEMBERS - 1), 'big');
    expect(g.memberCount).toBe(GROUP_MAX_MEMBERS);
    const last = friends[GROUP_MAX_MEMBERS - 1]!;
    const add = await call(h, `/api/chat/groups/${g.channel}/members`, owner.cookie, { body: { userId: last.id } });
    expect(add.status).toBe(400);
  });

  it('validates and filters names', async () => {
    const { h, alice, bob } = setup();
    const bad = async (name: unknown) =>
      (await call(h, '/api/chat/groups', alice.cookie, { body: { name, memberIds: [bob.id] } })).status;
    expect(await bad('')).toBe(400);
    expect(await bad('   ')).toBe(400);
    expect(await bad('x'.repeat(41))).toBe(400);
    expect(await bad(SLUR)).toBe(400);
    expect(await bad('shit crew')).toBe(400);
    expect(await bad(42)).toBe(400);
    const g = await createGroup(h, alice.cookie, [bob.id], '  Quiz   night  ');
    expect((g as any).name).toBe('Quiz night');
  });

  it('owner renames / adds / removes; members get 403; team chats are fixed', async () => {
    const { h, alice, bob, carol } = setup();
    const g = await createGroup(h, alice.cookie, [bob.id]);
    h.hub.clear();

    expect((await call(h, `/api/chat/groups/${g.channel}/rename`, bob.cookie, { body: { name: 'mine' } })).status).toBe(403);
    expect((await call(h, `/api/chat/groups/${g.channel}/members`, bob.cookie, { body: { userId: carol.id } })).status).toBe(403);
    expect((await call(h, `/api/chat/groups/${g.channel}/members/${alice.id}/remove`, bob.cookie, { body: {} })).status).toBe(403);

    const ren = await call(h, `/api/chat/groups/${g.channel}/rename`, alice.cookie, { body: { name: 'Renamed' } });
    expect(ren.status).toBe(200);
    expect(ren.body.group.name).toBe('Renamed');
    expect(targetsOf(groupEvents(h)[0])).toEqual([alice.id, bob.id].sort());

    h.hub.clear();
    const add = await call(h, `/api/chat/groups/${g.channel}/members`, alice.cookie, { body: { userId: carol.id } });
    expect(add.body.group.memberCount).toBe(3);
    expect(targetsOf(groupEvents(h)[0])).toEqual([alice.id, bob.id, carol.id].sort());
    // Adding again is a no-op.
    const again = await call(h, `/api/chat/groups/${g.channel}/members`, alice.cookie, { body: { userId: carol.id } });
    expect(again.body.group.memberCount).toBe(3);

    h.hub.clear();
    const rm = await call(h, `/api/chat/groups/${g.channel}/members/${bob.id}/remove`, alice.cookie, { body: {} });
    expect(rm.status).toBe(200);
    expect(rm.body.group.memberCount).toBe(2);
    expect(targetsOf(groupEvents(h)[0])).toEqual([alice.id, bob.id, carol.id].sort());
    expect((await call(h, `/api/chat/groups/${g.channel}`, bob.cookie)).status).toBe(404);
    expect((await call(h, `/api/chat/groups/${g.channel}/members/${bob.id}/remove`, alice.cookie, { body: {} })).status).toBe(404);
    expect((await call(h, `/api/chat/groups/${g.channel}/members/${alice.id}/remove`, alice.cookie, { body: {} })).status).toBe(400);

    // Team chat: members may read/post, but not manage.
    const team = addTeam(h, 'Testville North');
    setTeam(h, alice.id, team);
    for (const suffix of ['rename', 'members', 'leave', `members/${bob.id}/remove`]) {
      const r = await call(h, `/api/chat/groups/team:${team}/${suffix}`, alice.cookie, { body: { name: 'x', userId: bob.id } });
      expect(r.status, suffix).toBe(400);
    }
  });

  it('leave: owner hands off to the longest-standing member; the last one out deletes the group', async () => {
    const { h, alice, bob, carol } = setup();
    const g = await createGroup(h, alice.cookie, [bob.id]);
    h.now += 1000;
    await call(h, `/api/chat/groups/${g.channel}/members`, alice.cookie, { body: { userId: carol.id } });

    h.hub.clear();
    expect((await call(h, `/api/chat/groups/${g.channel}/leave`, alice.cookie, { body: {} })).status).toBe(200);
    expect(targetsOf(groupEvents(h)[0])).toEqual([alice.id, bob.id, carol.id].sort());
    const view = (await call(h, `/api/chat/groups/${g.channel}`, bob.cookie)).body;
    expect(view.group.ownerId).toBe(bob.id);
    expect(view.members).toEqual([
      { userId: bob.id, username: 'bob', role: 'owner' },
      { userId: carol.id, username: 'carol', role: 'member' },
    ]);
    expect((await call(h, `/api/chat/groups/${g.channel}`, alice.cookie)).status).toBe(404);

    // A plain member leaving keeps the owner.
    expect((await call(h, `/api/chat/groups/${g.channel}/leave`, carol.cookie, { body: {} })).status).toBe(200);
    expect((await call(h, `/api/chat/groups/${g.channel}`, bob.cookie)).body.group.ownerId).toBe(bob.id);

    expect((await call(h, `/api/chat/groups/${g.channel}/leave`, bob.cookie, { body: {} })).status).toBe(200);
    expect(h.raw.prepare('SELECT COUNT(*) AS c FROM chat_groups').get()).toEqual({ c: 0 });
    expect(h.raw.prepare('SELECT COUNT(*) AS c FROM chat_group_members').get()).toEqual({ c: 0 });
  });
});

// ---------------------------------------------------------------------------

describe('team chat', () => {
  it('membership follows users.team_id (approved teams only), bots listed like anyone', async () => {
    const h = makeHarness();
    const team = addTeam(h, 'Testville Academy');
    const pending = addTeam(h, 'Pending Prep', 'pending');
    const amy = addUser(h, 'amy', { teamId: team });
    const ben = addUser(h, 'ben', { teamId: team });
    const cal = addUser(h, 'cal');
    const pen = addUser(h, 'pen', { teamId: pending });
    const bot = someBot(h);
    setTeam(h, bot.id, team);

    const me = (await call(h, '/api/chat/me', amy.cookie)).body;
    expect(me.team).toEqual({ id: team, name: 'Testville Academy' });
    expect((await call(h, '/api/chat/me', cal.cookie)).body.team).toBeNull();
    expect((await call(h, '/api/chat/me', pen.cookie)).body.team).toBeNull();

    const list = (await call(h, '/api/chat/groups', amy.cookie)).body.groups;
    expect(list).toEqual([
      {
        channel: `team:${team}`,
        kind: 'team',
        id: team,
        name: 'Testville Academy',
        ownerId: null,
        memberCount: 3,
        lastMessage: null,
        unread: 0,
      },
    ]);
    const view = (await call(h, `/api/chat/groups/team:${team}`, ben.cookie)).body;
    expect(view.members.map((m: any) => m.userId).sort()).toEqual([amy.id, ben.id, bot.id].sort());
    expect(view.members.every((m: any) => m.role === 'member')).toBe(true);
    expect(hasKeyDeep(view, 'tosVersion')).toBe(false);
    expect(JSON.stringify(view)).not.toContain('"bot"');

    expect((await call(h, `/api/chat/groups/team:${team}`, cal.cookie)).status).toBe(404);
    expect((await call(h, `/api/chat/groups/team:${pending}`, pen.cookie)).status).toBe(404);

    // Switching teams moves the chat with you.
    setTeam(h, ben.id, null);
    expect((await call(h, `/api/chat/groups/team:${team}`, ben.cookie)).status).toBe(404);
    setTeam(h, cal.id, team);
    expect((await call(h, `/api/chat/groups/team:${team}`, cal.cookie)).status).toBe(200);
  });

  it('posts fan out to team members with the sender’s blocks excluded', async () => {
    const h = makeHarness();
    const team = addTeam(h, 'Testville North');
    const amy = addUser(h, 'amy', { teamId: team });
    const ben = addUser(h, 'ben', { teamId: team });
    const cal = addUser(h, 'cal', { teamId: team });
    await call(h, '/api/chat/blocks', cal.cookie, { body: { userId: amy.id } });
    h.hub.clear();
    const r = await call(h, `/api/chat/groups/team:${team}/messages`, amy.cookie, { body: { body: 'practice at 4' } });
    expect(r.status).toBe(200);
    expect(r.body.message).toMatchObject({ channel: `team:${team}`, username: 'amy', body: 'practice at 4' });
    const pub = h.hub.published.find((p) => p.event.t === 'message')!;
    expect(targetsOf(pub)).toEqual([amy.id, ben.id, cal.id].sort());
    expect(pub.exclude).toEqual([cal.id]);
    expect((await call(h, `/api/chat/groups/team:${team}`, cal.cookie)).body.messages).toEqual([]);
    expect((await call(h, `/api/chat/groups/team:${team}`, ben.cookie)).body.messages).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------

describe('group messages, unread, fan-out', () => {
  it('runs the pipeline (no 24h gate; mute, filter, rate) and fans out minus blocks', async () => {
    const { h, alice, bob, carol } = setup();
    const g = await createGroup(h, alice.cookie, [bob.id, carol.id]);
    await call(h, '/api/chat/blocks', carol.cookie, { body: { userId: bob.id } });
    h.hub.clear();

    const sent = await call(h, `/api/chat/groups/${g.channel}/messages`, bob.cookie, { body: { body: 'hey all' } });
    expect(sent.status).toBe(200);
    const pub = h.hub.published.find((p) => p.event.t === 'message')!;
    expect(targetsOf(pub)).toEqual([alice.id, bob.id, carol.id].sort());
    expect(pub.exclude).toEqual([carol.id]);

    expect((await call(h, `/api/chat/groups/${g.channel}/messages`, bob.cookie, { body: { body: SLUR } })).body.reason).toBe(
      'blocked_language',
    );
    expect((await call(h, `/api/chat/groups/${g.channel}/messages`, bob.cookie, { body: { body: 'hey all' } })).body.reason).toBe(
      'duplicate',
    );

    // A brand-new account can post in groups right away (DM rules).
    const newbie = addUser(h, 'newbie', { createdAt: h.now - 1000 });
    befriend(h, alice.id, newbie.id);
    await call(h, `/api/chat/groups/${g.channel}/members`, alice.cookie, { body: { userId: newbie.id } });
    expect((await call(h, `/api/chat/groups/${g.channel}/messages`, newbie.cookie, { body: { body: 'hello' } })).status).toBe(200);
    expect((await call(h, '/api/chat/lobby', newbie.cookie, { body: { body: 'hello lobby' } })).body.reason).toBe('too_new');

    // Muted users can't.
    h.raw.prepare('UPDATE users SET chat_muted_until = ? WHERE id = ?').run(h.now + DAY, carol.id);
    expect((await call(h, `/api/chat/groups/${g.channel}/messages`, carol.cookie, { body: { body: 'hi' } })).body.reason).toBe(
      'muted',
    );
  });

  it('counts unread per viewer (blocks excluded) in the list and ChatMe; read markers clear it', async () => {
    const { h, alice, bob, carol } = setup();
    const team = addTeam(h, 'Team X');
    setTeam(h, alice.id, team);
    setTeam(h, bob.id, team);
    const g = await createGroup(h, alice.cookie, [bob.id, carol.id]);
    await call(h, '/api/chat/blocks', alice.cookie, { body: { userId: carol.id } });

    await call(h, `/api/chat/groups/${g.channel}/messages`, bob.cookie, { body: { body: 'one' } });
    tick(h);
    const two = await call(h, `/api/chat/groups/${g.channel}/messages`, bob.cookie, { body: { body: 'two' } });
    tick(h);
    await call(h, `/api/chat/groups/${g.channel}/messages`, carol.cookie, { body: { body: 'from carol' } });
    tick(h);
    await call(h, `/api/chat/groups/team:${team}/messages`, bob.cookie, { body: { body: 'team msg' } });
    tick(h);
    await call(h, `/api/chat/groups/${g.channel}/messages`, alice.cookie, { body: { body: 'mine' } });

    const me = (await call(h, '/api/chat/me', alice.cookie)).body;
    expect(me.unread.groups).toBe(3);
    const list = (await call(h, '/api/chat/groups', alice.cookie)).body.groups;
    expect(list.map((x: any) => x.channel)).toEqual([g.channel, `team:${team}`]); // newest activity first
    expect(list[0].unread).toBe(2);
    expect(list[0].lastMessage.body).toBe('mine');
    expect(list[1].unread).toBe(1);

    expect((await call(h, `/api/chat/groups/${g.channel}/read`, alice.cookie, { body: { lastId: two.body.message.id } })).status).toBe(200);
    expect((await call(h, `/api/chat/groups/${g.channel}/read`, alice.cookie, { body: { lastId: 'x' } })).status).toBe(400);
    expect((await call(h, '/api/chat/me', alice.cookie)).body.unread.groups).toBe(1);
    // Carol (blocked by alice) sees bob's messages but not alice's.
    const carolView = (await call(h, `/api/chat/groups/${g.channel}`, carol.cookie)).body.messages.map((m: any) => m.body);
    expect(carolView).toEqual(['one', 'two', 'from carol']);
  });

  it('pages history with ?before=', async () => {
    const { h, alice, bob } = setup();
    const g = await createGroup(h, alice.cookie, [bob.id]);
    const ids: number[] = [];
    for (let i = 0; i < 55; i++) {
      tick(h, 20_000);
      ids.push((await call(h, `/api/chat/groups/${g.channel}/messages`, alice.cookie, { body: { body: `m${i}` } })).body.message.id);
    }
    const page1 = (await call(h, `/api/chat/groups/${g.channel}`, bob.cookie)).body.messages;
    expect(page1).toHaveLength(50);
    expect(page1[0].body).toBe('m5');
    const page2 = (await call(h, `/api/chat/groups/${g.channel}?before=${page1[0].id}`, bob.cookie)).body.messages;
    expect(page2.map((m: any) => m.body)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
  });
});

// ---------------------------------------------------------------------------

describe('reports in groups', () => {
  it('members can report; 3 reporters auto-hide and members hear the delete; outsiders 404', async () => {
    const h = makeHarness();
    const owner = addUser(h, 'owner');
    const troll = addUser(h, 'troll');
    const rs = [addUser(h, 'r1'), addUser(h, 'r2'), addUser(h, 'r3')];
    const outsider = addUser(h, 'outsider');
    for (const u of [troll, ...rs]) befriend(h, owner.id, u.id);
    const g = await createGroup(h, owner.cookie, [troll.id, ...rs.map((r) => r.id)]);
    const msg = (await call(h, `/api/chat/groups/${g.channel}/messages`, troll.cookie, { body: { body: 'rude' } })).body.message;

    expect((await call(h, `/api/chat/messages/${msg.id}/report`, outsider.cookie, { body: { reason: 'spam' } })).status).toBe(404);
    h.hub.clear();
    for (const r of rs) {
      expect((await call(h, `/api/chat/messages/${msg.id}/report`, r.cookie, { body: { reason: 'harassment' } })).status).toBe(200);
    }
    const del = h.hub.published.find((p) => p.event.t === 'deleted')!;
    expect(del.event).toEqual({ t: 'deleted', channel: g.channel, messageId: msg.id });
    expect(targetsOf(del)).toEqual([owner.id, troll.id, ...rs.map((r) => r.id)].sort());
    expect((await call(h, `/api/chat/groups/${g.channel}`, owner.cookie)).body.messages).toEqual([]);
  });

  it('admin delete of a team message tells the team; of a room side message tells the room', async () => {
    const h = makeHarness();
    const mod = addUser(h, 'mod', { role: 'admin' });
    const team = addTeam(h, 'T');
    const amy = addUser(h, 'amy', { teamId: team });
    const ben = addUser(h, 'ben', { teamId: team });
    const m = (await call(h, `/api/chat/groups/team:${team}/messages`, amy.cookie, { body: { body: 'x' } })).body.message;
    h.hub.clear();
    const res = await handleChatAdmin(req(`/api/admin/chat/messages/${m.id}/delete`, mod.cookie, { body: {} }), h.deps());
    expect(res!.status).toBe(200);
    const del = h.hub.published.find((p) => p.event.t === 'deleted')!;
    expect(targetsOf(del)).toEqual([amy.id, ben.id].sort());

    const side = await d1ChatStore(h.db).insertMessage({ channel: 'room:ABCD:a', userId: amy.id, body: 'side', createdAt: h.now });
    await handleChatAdmin(req(`/api/admin/chat/messages/${side.id}/delete`, mod.cookie, { body: {} }), h.deps());
    expect(h.rooms.deleted).toEqual([{ code: 'ABCD', messageId: side.id }]);
  });
});

// ---------------------------------------------------------------------------

describe('admin group browsing', () => {
  it('gates on admin', async () => {
    const { h, alice } = setup();
    for (const p of ['/api/admin/chat/groups?userId=1', '/api/admin/chat/channel/group:1']) {
      expect((await admin(h, p, null)).status).toBe(401);
      expect((await admin(h, p, alice.cookie)).status).toBe(403);
    }
  });

  it('lists a user’s groups + team chat and reads any channel oldest first, with roles', async () => {
    const { h, alice, bob } = setup();
    const mod = addUser(h, 'mod', { role: 'admin' });
    const team = addTeam(h, 'Testville Prep');
    setTeam(h, alice.id, team);
    const bot = someBot(h);
    setTeam(h, bot.id, team);
    const g = await createGroup(h, alice.cookie, [bob.id], 'Crew');
    await call(h, `/api/chat/groups/${g.channel}/messages`, bob.cookie, { body: { body: 'a' } });
    tick(h);
    await call(h, `/api/chat/groups/${g.channel}/messages`, alice.cookie, { body: { body: 'b' } });
    await d1ChatStore(h.db).insertMessage({ channel: `team:${team}`, userId: bot.id, body: 'bot line', createdAt: h.now });

    expect((await admin(h, '/api/admin/chat/groups', mod.cookie)).status).toBe(400);
    const groups = (await admin(h, `/api/admin/chat/groups?userId=${alice.id}`, mod.cookie)).body.groups;
    expect(groups).toEqual([
      { channel: `team:${team}`, name: 'Testville Prep', kind: 'team', memberCount: 2, lastMessageAt: h.now, count: 1 },
      { channel: g.channel, name: 'Crew', kind: 'group', memberCount: 2, lastMessageAt: h.now, count: 2 },
    ]);

    const msgs = (await admin(h, `/api/admin/chat/channel/${g.channel}`, mod.cookie)).body.messages;
    expect(msgs.map((m: any) => m.body)).toEqual(['a', 'b']);
    expect(msgs[0]).toHaveProperty('role', 'user');
    const teamMsgs = (await admin(h, `/api/admin/chat/channel/team%3A${team}`, mod.cookie)).body.messages;
    expect(teamMsgs[0]).toMatchObject({ body: 'bot line', role: 'bot' });
    const before = (await admin(h, `/api/admin/chat/channel/${g.channel}?before=${msgs[1].id}`, mod.cookie)).body.messages;
    expect(before.map((m: any) => m.body)).toEqual(['a']);

    await d1ChatStore(h.db).insertMessage({ channel: 'room:ABCD:b', userId: bob.id, body: 'side', createdAt: h.now });
    const side = (await admin(h, '/api/admin/chat/channel/room:abcd:b', mod.cookie)).body.messages;
    expect(side.map((m: any) => m.body)).toEqual(['side']);
    expect((await admin(h, '/api/admin/chat/channel/nonsense', mod.cookie)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------

describe('retention', () => {
  it('keeps group / team 90 days and room side channels 7 days', async () => {
    const h = makeHarness();
    const u = addUser(h, 'u');
    const store = d1ChatStore(h.db);
    const now = T0 + 200 * DAY;
    const put = (channel: string, age: number) =>
      store.insertMessage({ channel, userId: u.id, body: channel, createdAt: now - age });
    await put('group:1', LONG_RETENTION_MS - DAY);
    await put('group:1', LONG_RETENTION_MS + DAY);
    await put('team:1', LONG_RETENTION_MS - DAY);
    await put('team:1', LONG_RETENTION_MS + DAY);
    await put('room:ABCD:a', ROOM_RETENTION_MS - DAY);
    await put('room:ABCD:a', ROOM_RETENTION_MS + DAY);
    expect(await store.pruneRetention(now)).toBe(3);
    const left = h.raw.prepare('SELECT channel FROM chat_messages ORDER BY id').all() as Array<{ channel: string }>;
    expect(left.map((r) => r.channel)).toEqual(['group:1', 'team:1', 'room:ABCD:a']);
  });
});
