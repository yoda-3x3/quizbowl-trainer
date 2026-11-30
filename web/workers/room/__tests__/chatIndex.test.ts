/**
 * index.ts chat wiring: /api/chat/ws forwarding, /api/admin/chat routing
 * ahead of the generic admin dispatch, and the cron's chat work.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addUser, DAY, makeTestDb, type TestDb } from './chatTestDb';
import { d1ChatStore } from '../chatStore';

const lobbyCalls: Array<Record<string, unknown>> = [];
vi.mock('../botLobby', () => ({
  maybePostLobbyBotLine: vi.fn(async (d: Record<string, unknown>) => {
    lobbyCalls.push(d);
    return null;
  }),
}));

const { default: worker } = await import('../index');

const SECRET = 'idx-secret';

interface HubCall {
  path: string;
  headers: Headers;
  body: string | null;
}

function makeEnv(t: TestDb, connectedUsers = 2) {
  const hubCalls: HubCall[] = [];
  const stub = {
    async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
      const r = typeof input === 'string' ? new Request(input, init) : input;
      const path = new URL(r.url).pathname;
      const body = r.method === 'GET' ? null : await r.text().catch(() => null);
      hubCalls.push({ path, headers: r.headers, body });
      if (path === '/__internal/stats') return Response.json({ connectedUsers });
      if (path === '/__internal/online') return Response.json({ online: [] });
      return Response.json({ ok: true });
    },
  };
  const ns = { idFromName: (n: string) => n, get: () => stub };
  const env = {
    DB: t.db,
    INTERNAL_SECRET: SECRET,
    CHAT_HUB: ns,
    ROOM: ns,
  };
  return { env: env as never, hubCalls };
}

beforeEach(() => {
  lobbyCalls.length = 0;
});

describe('/api/chat/ws', () => {
  it('forwards to the hub with the session user id, replacing any client copy', async () => {
    const t = makeTestDb();
    const a = addUser(t, 'alice');
    const { env, hubCalls } = makeEnv(t);
    await worker.fetch(
      new Request('https://x.test/api/chat/ws', {
        headers: { Upgrade: 'websocket', cookie: a.cookie, 'x-qb-user-id': '999' },
      }),
      env,
    );
    expect(hubCalls).toHaveLength(1);
    expect(hubCalls[0]!.path).toBe('/api/chat/ws');
    expect(hubCalls[0]!.headers.get('x-qb-user-id')).toBe(String(a.id));
  });

  it('401s signed-out sockets without reaching the hub', async () => {
    const t = makeTestDb();
    const { env, hubCalls } = makeEnv(t);
    const res = await worker.fetch(
      new Request('https://x.test/api/chat/ws', { headers: { Upgrade: 'websocket', 'x-qb-user-id': '1' } }),
      env,
    );
    expect(res.status).toBe(401);
    expect(hubCalls).toEqual([]);
  });
});

describe('routing', () => {
  it('/api/admin/chat/* is handled by chatAdmin (403 for non-admins) and /api/chat/* by chatApi', async () => {
    const t = makeTestDb();
    const a = addUser(t, 'alice');
    const mod = addUser(t, 'mod', { role: 'admin' });
    const { env } = makeEnv(t);
    const denied = await worker.fetch(new Request('https://x.test/api/admin/chat/reports', { headers: { cookie: a.cookie } }), env);
    expect(denied.status).toBe(403);
    const ok = await worker.fetch(new Request('https://x.test/api/admin/chat/reports', { headers: { cookie: mod.cookie } }), env);
    expect(await ok.json()).toEqual({ reports: [] });
    const me = await worker.fetch(new Request('https://x.test/api/chat/me', { headers: { cookie: a.cookie } }), env);
    expect(await me.json()).toMatchObject({ userId: a.id, username: 'alice' });
  });
});

describe('scheduled', () => {
  it('prunes chat retention and calls the lobby bot hook with the hub head-count', async () => {
    const t = makeTestDb();
    const a = addUser(t, 'alice');
    const store = d1ChatStore(t.db);
    const now = Date.now();
    const old = await store.insertMessage({ channel: 'room:ABCD', userId: a.id, body: 'old', createdAt: now - 8 * DAY });
    const fresh = await store.insertMessage({ channel: 'lobby', userId: a.id, body: 'fresh', createdAt: now - DAY });
    const { env, hubCalls } = makeEnv(t, 3);

    await worker.scheduled({}, env);

    expect(await store.getMessage(old.id)).toBeNull();
    expect(await store.getMessage(fresh.id)).not.toBeNull();
    expect(hubCalls.map((c) => c.path)).toContain('/__internal/stats');
    expect(hubCalls.find((c) => c.path === '/__internal/stats')!.headers.get('x-internal-secret')).toBe(SECRET);
    expect(lobbyCalls).toHaveLength(1);
    const d = lobbyCalls[0]!;
    expect(d.humansOnline).toBe(3);
    expect(d.random).toBe(Math.random);
    expect(typeof d.now).toBe('number');
    expect(typeof (d.store as { insertMessage?: unknown }).insertMessage).toBe('function');
    expect(typeof (d.hub as { publish?: unknown }).publish).toBe('function');
  });
});
