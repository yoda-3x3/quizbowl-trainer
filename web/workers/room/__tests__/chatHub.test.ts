/**
 * ChatHub DO fan-out, presence and stats, with a fake DurableObjectState
 * that mimics the hibernation API (tags + serialized attachments).
 */

import { describe, expect, it } from 'vitest';
import { ChatHub } from '../chatHub';
import { d1ChatStore } from '../chatStore';
import { addUser, makeHarness, someBot } from './chatTestDb';

const SECRET = 's3cret';

class FakeSocket {
  sent: unknown[] = [];
  private attachment: unknown = null;
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  serializeAttachment(v: unknown): void {
    this.attachment = structuredClone(v);
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
  close(): void {}
}

class FakeState {
  sockets: Array<{ ws: FakeSocket; tags: string[] }> = [];
  acceptWebSocket(ws: FakeSocket, tags: string[]): void {
    this.sockets.push({ ws, tags });
  }
  getWebSockets(tag?: string): FakeSocket[] {
    return this.sockets.filter((s) => tag == null || s.tags.includes(tag)).map((s) => s.ws);
  }
  setWebSocketAutoResponse(): void {}
  drop(ws: FakeSocket): void {
    this.sockets = this.sockets.filter((s) => s.ws !== ws);
  }
}

function makeHub() {
  const h = makeHarness();
  const state = new FakeState();
  const hub = new ChatHub(state as unknown as DurableObjectState, { DB: h.db, INTERNAL_SECRET: SECRET });
  const connect = async (uid: number) => {
    const ws = new FakeSocket();
    await hub.acceptUser(ws as unknown as WebSocket, uid);
    return ws;
  };
  const close = async (ws: FakeSocket) => {
    // The runtime calls webSocketClose while the socket is still listed.
    await hub.webSocketClose(ws as unknown as WebSocket, 1000, '');
    state.drop(ws);
  };
  const internal = (path: string, body?: unknown, secret = SECRET) =>
    hub.fetch(
      new Request(`https://do${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-internal-secret': secret, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  return { h, state, hub, connect, close, internal };
}

describe('ChatHub', () => {
  it('fans lobby events to everyone except excluded users, targeted events to those users only', async () => {
    const { connect, internal } = makeHub();
    const a = await connect(1);
    const a2 = await connect(1);
    const b = await connect(2);
    const c = await connect(3);
    const ev = { t: 'requests' };

    const r = await internal('/__internal/publish', { targets: 'lobby', exclude: [2], event: ev });
    expect(await r.json()).toEqual({ ok: true, delivered: 3 });
    expect([a.sent, a2.sent, b.sent, c.sent]).toEqual([[ev], [ev], [], [ev]]);

    await internal('/__internal/publish', { targets: [2, 3], event: { t: 'friends' } });
    expect(b.sent).toEqual([{ t: 'friends' }]);
    expect(a.sent).toHaveLength(1);

    expect(await (await internal('/__internal/online', { ids: [1, 2, 9] })).json()).toEqual({ online: [1, 2] });
  });

  it('rejects internal calls without the secret and websockets without a user header', async () => {
    const { internal, hub } = makeHub();
    expect((await internal('/__internal/stats', undefined, 'wrong')).status).toBe(403);
    const res = await hub.fetch(new Request('https://do/api/chat/ws', { headers: { Upgrade: 'websocket' } }));
    expect(res.status).toBe(401);
  });

  it('announces presence to accepted friends on first connect and last disconnect', async () => {
    const { h, connect, close } = makeHub();
    const a = addUser(h, 'alice');
    const b = addUser(h, 'bob');
    const c = addUser(h, 'carol');
    const store = d1ChatStore(h.db);
    await store.putFriendship({
      userA: a.id,
      userB: b.id,
      status: 'accepted',
      requestedBy: a.id,
      suppressed: false,
      createdAt: 0,
      acceptedAt: 0,
    });
    const bobWs = await connect(b.id);
    const carolWs = await connect(c.id);
    const a1 = await connect(a.id);
    const a2 = await connect(a.id);
    expect(bobWs.sent).toEqual([{ t: 'presence', userId: a.id, online: true }]);
    expect(carolWs.sent).toEqual([]);

    await close(a1);
    expect(bobWs.sent).toHaveLength(1); // still one socket open
    await close(a2);
    expect(bobWs.sent).toEqual([
      { t: 'presence', userId: a.id, online: true },
      { t: 'presence', userId: a.id, online: false },
    ]);
  });

  it('stats counts distinct non-bot users', async () => {
    const { h, connect, internal } = makeHub();
    const a = addUser(h, 'alice');
    const bot = someBot(h);
    await connect(a.id);
    await connect(a.id);
    await connect(bot.id);
    expect(await (await internal('/__internal/stats')).json()).toEqual({ connectedUsers: 1 });
  });
});
