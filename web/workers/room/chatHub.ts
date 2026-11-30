/**
 * ChatHub Durable Object: one global instance (idFromName('global')) holding
 * every signed-in client's chat websocket (GET /api/chat/ws).
 *
 * Design: hibernatable websockets (state.acceptWebSocket). The hub is almost
 * always idle sockets waiting for a rare event, which is exactly the case
 * hibernation is for: the object can be evicted between events without
 * dropping connections or billing wall-clock time. Nothing lives in memory;
 * each socket carries its user id as a tag (for getWebSockets(tag) lookups)
 * and as its serialized attachment, so a woken hub knows who is connected
 * without any rebuild step. The client's {t:'ping'} keepalive is answered by
 * setWebSocketAutoResponse, so pings never wake the object at all.
 *
 * Presence: when a user's FIRST socket connects or their LAST one closes,
 * the hub sends {t:'presence'} to their accepted friends (read from D1).
 * "Online" means "has at least one hub socket", which is also what
 * /__internal/online answers. Room.ts is the other contrast: its game state
 * lives in memory and needs timers, so it does not hibernate its sockets.
 *
 * Internal endpoints (x-internal-secret = env.INTERNAL_SECRET):
 *   POST /__internal/publish  HubPublish        -> {ok, delivered}
 *   POST /__internal/online   {ids: number[]}   -> {online: number[]}
 *   GET  /__internal/stats                      -> {connectedUsers}
 */

import { d1ChatStore } from './chatStore';
import type { HubEvent, HubPublish } from './chatTypes';

/** Same header room.ts uses; index.ts sets it from the resolved session only. */
export const HUB_USER_HEADER = 'x-qb-user-id';
/** Sockets one account may hold open at once (tabs / devices). */
export const MAX_SOCKETS_PER_USER = 8;

export interface ChatHubEnv {
  DB?: D1Database;
  INTERNAL_SECRET?: string;
}

interface Attachment {
  uid: number;
}

const tagOf = (uid: number) => `u:${uid}`;

function uidOf(ws: WebSocket): number | null {
  try {
    const a = ws.deserializeAttachment() as Attachment | null;
    return a && typeof a.uid === 'number' ? a.uid : null;
  } catch {
    return null;
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const isUserId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function parsePublish(v: unknown): HubPublish | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const targets = p.targets;
  if (targets !== 'lobby' && !(Array.isArray(targets) && targets.every(isUserId))) return null;
  const event = p.event as Record<string, unknown> | undefined;
  if (!event || typeof event !== 'object' || typeof event.t !== 'string') return null;
  const exclude = Array.isArray(p.exclude) ? p.exclude.filter(isUserId) : undefined;
  return { targets: targets as HubPublish['targets'], event: event as unknown as HubEvent, ...(exclude ? { exclude } : {}) };
}

export class ChatHub implements DurableObject {
  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: ChatHubEnv,
  ) {
    if (typeof WebSocketRequestResponsePair !== 'undefined') {
      try {
        this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
      } catch {
        // Older runtimes: webSocketMessage answers pings instead.
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/__internal/')) {
      const presented = request.headers.get('x-internal-secret') ?? '';
      const expected = this.env.INTERNAL_SECRET ?? '';
      if (expected.length === 0 || !constantTimeEquals(presented, expected)) {
        return new Response('forbidden', { status: 403 });
      }
      if (url.pathname === '/__internal/publish' && request.method === 'POST') {
        const p = parsePublish(await request.json().catch(() => null));
        if (!p) return Response.json({ error: 'bad publish' }, { status: 400 });
        return Response.json({ ok: true, delivered: this.publish(p) });
      }
      if (url.pathname === '/__internal/online' && request.method === 'POST') {
        const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
        const ids = Array.isArray(body?.ids) ? body.ids.filter(isUserId) : [];
        return Response.json({ online: this.online(ids) });
      }
      if (url.pathname === '/__internal/stats' && request.method === 'GET') {
        return Response.json({ connectedUsers: await this.connectedHumans() });
      }
      return new Response('not found', { status: 404 });
    }

    if (url.pathname.endsWith('/ws')) {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('expected websocket', { status: 426 });
      }
      const uid = Number(request.headers.get(HUB_USER_HEADER));
      if (!isUserId(uid)) return new Response('not signed in', { status: 401 });
      if (this.ctx.getWebSockets(tagOf(uid)).length >= MAX_SOCKETS_PER_USER) {
        return new Response('too many connections', { status: 429 });
      }
      const pair = new WebSocketPair();
      await this.acceptUser(pair[1], uid);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    return new Response('not found', { status: 404 });
  }

  /** Accepts a server-side socket for `uid` (the /ws upgrade calls this). */
  async acceptUser(ws: WebSocket, uid: number): Promise<void> {
    const first = this.ctx.getWebSockets(tagOf(uid)).length === 0;
    this.ctx.acceptWebSocket(ws, [tagOf(uid)]);
    ws.serializeAttachment({ uid } satisfies Attachment);
    if (first) await this.announcePresence(uid, true);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    try {
      const m = JSON.parse(message) as { t?: unknown };
      if (m && m.t === 'ping') ws.send(JSON.stringify({ t: 'pong' } satisfies HubEvent));
    } catch {
      // Clients only ever send pings; ignore anything else.
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // Already closed.
    }
    await this.disconnected(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.disconnected(ws);
  }

  private async disconnected(ws: WebSocket): Promise<void> {
    const uid = uidOf(ws);
    if (uid == null) return;
    const remaining = this.ctx.getWebSockets(tagOf(uid)).filter((s) => s !== ws);
    if (remaining.length === 0) await this.announcePresence(uid, false);
  }

  private async announcePresence(uid: number, online: boolean): Promise<void> {
    if (!this.env.DB) return;
    try {
      const friends = await d1ChatStore(this.env.DB).friendIds(uid);
      if (friends.length > 0) this.publish({ targets: friends, event: { t: 'presence', userId: uid, online } });
    } catch (err) {
      console.error('chat presence failed', err);
    }
  }

  /** Fans an event out; returns how many sockets it was sent to. */
  publish(p: HubPublish): number {
    const exclude = new Set(p.exclude ?? []);
    const sockets =
      p.targets === 'lobby'
        ? this.ctx.getWebSockets()
        : [...new Set(p.targets)].flatMap((id) => this.ctx.getWebSockets(tagOf(id)));
    const data = JSON.stringify(p.event);
    let delivered = 0;
    for (const ws of sockets) {
      const uid = uidOf(ws);
      if (uid == null || exclude.has(uid)) continue;
      try {
        ws.send(data);
        delivered++;
      } catch {
        // Socket is closing; its close handler cleans up.
      }
    }
    return delivered;
  }

  online(ids: number[]): number[] {
    return [...new Set(ids)].filter((id) => this.ctx.getWebSockets(tagOf(id)).length > 0);
  }

  /** Distinct connected users, not counting bot accounts. */
  private async connectedHumans(): Promise<number> {
    const uids = [...new Set(this.ctx.getWebSockets().map(uidOf).filter((u): u is number => u != null))];
    if (uids.length === 0 || !this.env.DB) return uids.length;
    // Bots have no sessions so should never appear here; check anyway.
    let bots = 0;
    try {
      for (let i = 0; i < uids.length; i += 90) {
        const chunk = uids.slice(i, i + 90);
        const row = await this.env.DB.prepare(
          `SELECT COUNT(*) AS c FROM users WHERE role = 'bot' AND id IN (${chunk.map(() => '?').join(',')})`,
        )
          .bind(...chunk)
          .first<{ c: number }>();
        bots += Number(row?.c ?? 0);
      }
    } catch (err) {
      console.error('chat hub stats lookup failed', err);
      bots = 0;
    }
    return uids.length - bots;
  }
}
