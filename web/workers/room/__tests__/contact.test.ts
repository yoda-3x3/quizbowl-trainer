/**
 * Endpoint tests for the Contact & feedback module.
 *
 * In-memory fakes only: a partial AuthStore (just the two lookups session
 * resolution needs) and a ContactStore over an array. The real table comes
 * from migration 0014.
 */

import { describe, expect, it } from 'vitest';
import type { AuthStore, RequestContext, Role, StoredUser } from '../auth';
import {
  CONTACT_BODY_MAX,
  CONTACT_WINDOW_MS,
  handleAdminContact,
  handleContact,
  parseContactBody,
  sha256Hex,
  type ContactMessageView,
  type ContactState,
  type ContactStore,
  type NewContactMessage,
} from '../contact';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface Row extends NewContactMessage {
  id: number;
  resolvedAt: number | null;
  resolvedBy: number | null;
}

class MemoryContactStore implements ContactStore {
  rows: Row[] = [];
  private nextId = 1;
  constructor(private users: Map<number, StoredUser>) {}

  async countSince(clientKey: string, since: number) {
    return this.rows.filter((r) => r.clientKey === clientKey && r.createdAt >= since).length;
  }
  async insert(msg: NewContactMessage) {
    const id = this.nextId++;
    this.rows.push({ ...msg, id, resolvedAt: null, resolvedBy: null });
    return id;
  }
  async list(state: ContactState, limit: number): Promise<ContactMessageView[]> {
    return this.rows
      .filter((r) => (state === 'open' ? r.resolvedAt === null : r.resolvedAt !== null))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((r) => ({
        id: r.id,
        username: r.userId != null ? this.users.get(r.userId)?.username ?? null : null,
        kind: r.kind,
        body: r.body,
        replyTo: r.replyTo,
        createdAt: r.createdAt,
        resolvedAt: r.resolvedAt,
      }));
  }
  async findResolvedAt(id: number) {
    const r = this.rows.find((x) => x.id === id);
    return r ? r.resolvedAt : undefined;
  }
  async resolve(id: number, by: number, at: number) {
    const r = this.rows.find((x) => x.id === id);
    if (r && r.resolvedAt === null) {
      r.resolvedAt = at;
      r.resolvedBy = by;
    }
  }
}

function makeWorld() {
  const users = new Map<number, StoredUser>();
  const sessions = new Map<string, number>();
  const addUser = (id: number, username: string, role: Role) => {
    users.set(id, { id, username, pwHash: 'x', role, createdAt: 0, bannedAt: null });
    sessions.set(`tok${id}`, id);
    return `session=tok${id}`;
  };
  const authStore = {
    async findSession(token: string) {
      const userId = sessions.get(token);
      return userId ? { userId, expiresAt: Number.MAX_SAFE_INTEGER } : null;
    },
    async findUserById(id: number) {
      const u = users.get(id);
      return u ? { ...u } : null;
    },
  } as unknown as AuthStore;
  const store = new MemoryContactStore(users);
  return { users, addUser, authStore, store };
}

function ctxAt(now: number, ip = '203.0.113.7'): RequestContext {
  return { ip, colo: 'test', now };
}

function req(method: string, path: string, body?: unknown, cookie?: string): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  return new Request(`https://x${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const T0 = 1_800_000_000_000;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe('parseContactBody', () => {
  it('accepts each kind and trims the body', () => {
    for (const kind of ['bug', 'idea', 'safety', 'other']) {
      const p = parseContactBody({ kind, body: '  hi  ' });
      expect(p).toEqual({ ok: true, kind, body: 'hi', replyTo: null });
    }
  });

  it('rejects an unknown kind, empty body and over-long body', () => {
    expect(parseContactBody({ kind: 'spam', body: 'x' }).ok).toBe(false);
    expect(parseContactBody({ kind: 'bug', body: '   ' }).ok).toBe(false);
    expect(parseContactBody({ kind: 'bug', body: 'x'.repeat(CONTACT_BODY_MAX) }).ok).toBe(true);
    expect(parseContactBody({ kind: 'bug', body: 'x'.repeat(CONTACT_BODY_MAX + 1) }).ok).toBe(false);
    expect(parseContactBody(null).ok).toBe(false);
  });

  it('treats an empty replyTo as null and checks the loose email shape', () => {
    expect(parseContactBody({ kind: 'bug', body: 'x', replyTo: '  ' })).toMatchObject({ ok: true, replyTo: null });
    expect(parseContactBody({ kind: 'bug', body: 'x', replyTo: 'a@b.co' })).toMatchObject({ ok: true, replyTo: 'a@b.co' });
    expect(parseContactBody({ kind: 'bug', body: 'x', replyTo: 'nope' }).ok).toBe(false);
    expect(parseContactBody({ kind: 'bug', body: 'x', replyTo: 'a b@c.d' }).ok).toBe(false);
    const long = `${'a'.repeat(195)}@b.com`;
    expect(long.length).toBeGreaterThan(200);
    expect(parseContactBody({ kind: 'bug', body: 'x', replyTo: long }).ok).toBe(false);
    expect(parseContactBody({ kind: 'bug', body: 'x', replyTo: 5 }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// POST /api/contact
// ---------------------------------------------------------------------------

describe('POST /api/contact', () => {
  it('ignores other paths', async () => {
    const w = makeWorld();
    expect(await handleContact(req('GET', '/api/other'), w.authStore, w.store, ctxAt(T0))).toBeNull();
  });

  it('stores a signed-out message keyed by a hash of the IP, never the IP itself', async () => {
    const w = makeWorld();
    const res = await handleContact(
      req('POST', '/api/contact', { kind: 'bug', body: 'broken', replyTo: 'me@x.org' }),
      w.authStore,
      w.store,
      ctxAt(T0),
    );
    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual({ ok: true });
    expect(w.store.rows).toHaveLength(1);
    const row = w.store.rows[0]!;
    expect(row.userId).toBeNull();
    expect(row.replyTo).toBe('me@x.org');
    expect(row.clientKey).toBe(`ip:${await sha256Hex('203.0.113.7')}`);
    expect(JSON.stringify(row)).not.toContain('203.0.113.7');
  });

  it('stores the user id when signed in', async () => {
    const w = makeWorld();
    const cookie = w.addUser(5, 'bob', 'user');
    const res = await handleContact(
      req('POST', '/api/contact', { kind: 'idea', body: 'more bonuses' }, cookie),
      w.authStore,
      w.store,
      ctxAt(T0),
    );
    expect(res?.status).toBe(200);
    expect(w.store.rows[0]).toMatchObject({ userId: 5, clientKey: 'u:5', replyTo: null });
  });

  it('returns 400 with an error for a bad body', async () => {
    const w = makeWorld();
    const res = await handleContact(
      req('POST', '/api/contact', { kind: 'bug', body: '' }),
      w.authStore,
      w.store,
      ctxAt(T0),
    );
    expect(res?.status).toBe(400);
    expect((await res?.json()) as { error: string }).toHaveProperty('error');
    expect(w.store.rows).toHaveLength(0);
  });

  it('limits signed-out senders to 3 per hour per IP', async () => {
    const w = makeWorld();
    const send = (now: number, ip?: string) =>
      handleContact(req('POST', '/api/contact', { kind: 'other', body: 'hi' }), w.authStore, w.store, ctxAt(now, ip));
    for (let i = 0; i < 3; i++) expect((await send(T0 + i))?.status).toBe(200);
    expect((await send(T0 + 10))?.status).toBe(429);
    // A different IP has its own bucket.
    expect((await send(T0 + 11, '198.51.100.1'))?.status).toBe(200);
    // An hour later the first sends fall out of the window.
    expect((await send(T0 + CONTACT_WINDOW_MS + 5))?.status).toBe(200);
  });

  it('limits signed-in senders to 10 per hour', async () => {
    const w = makeWorld();
    const cookie = w.addUser(2, 'amy', 'user');
    const send = () =>
      handleContact(req('POST', '/api/contact', { kind: 'bug', body: 'x' }, cookie), w.authStore, w.store, ctxAt(T0));
    for (let i = 0; i < 10; i++) expect((await send())?.status).toBe(200);
    expect((await send())?.status).toBe(429);
  });
});

// ---------------------------------------------------------------------------
// Admin inbox
// ---------------------------------------------------------------------------

describe('admin contact routes', () => {
  async function seeded() {
    const w = makeWorld();
    const admin = w.addUser(1, 'alice', 'admin');
    const user = w.addUser(2, 'bob', 'user');
    await handleContact(req('POST', '/api/contact', { kind: 'bug', body: 'from bob' }, user), w.authStore, w.store, ctxAt(T0));
    await handleContact(req('POST', '/api/contact', { kind: 'safety', body: 'from guest' }), w.authStore, w.store, ctxAt(T0 + 1));
    return { ...w, admin, user };
  }

  it('ignores non-contact admin paths', async () => {
    const w = await seeded();
    expect(await handleAdminContact(req('GET', '/api/admin/users', undefined, w.admin), w.authStore, w.store, ctxAt(T0))).toBeNull();
  });

  it('401s signed out and 403s a non-admin', async () => {
    const w = await seeded();
    expect((await handleAdminContact(req('GET', '/api/admin/contact'), w.authStore, w.store, ctxAt(T0)))?.status).toBe(401);
    expect((await handleAdminContact(req('GET', '/api/admin/contact', undefined, w.user), w.authStore, w.store, ctxAt(T0)))?.status).toBe(403);
    expect((await handleAdminContact(req('POST', '/api/admin/contact/1/resolve', {}, w.user), w.authStore, w.store, ctxAt(T0)))?.status).toBe(403);
  });

  it('lists open messages with username or null', async () => {
    const w = await seeded();
    const res = await handleAdminContact(req('GET', '/api/admin/contact?state=open', undefined, w.admin), w.authStore, w.store, ctxAt(T0));
    expect(res?.status).toBe(200);
    const { messages } = (await res?.json()) as { messages: ContactMessageView[] };
    expect(messages.map((m) => [m.body, m.username, m.kind])).toEqual([
      ['from guest', null, 'safety'],
      ['from bob', 'bob', 'bug'],
    ]);
    expect(messages[0]).toHaveProperty('replyTo', null);
    expect(messages[0]).toHaveProperty('resolvedAt', null);
  });

  it('rejects an unknown state', async () => {
    const w = await seeded();
    const res = await handleAdminContact(req('GET', '/api/admin/contact?state=all', undefined, w.admin), w.authStore, w.store, ctxAt(T0));
    expect(res?.status).toBe(400);
  });

  it('resolves a message, keeps the first timestamp on a repeat, and 404s an unknown id', async () => {
    const w = await seeded();
    const r1 = await handleAdminContact(req('POST', '/api/admin/contact/1/resolve', {}, w.admin), w.authStore, w.store, ctxAt(T0 + 100));
    expect(r1?.status).toBe(200);
    expect(await r1?.json()).toEqual({ ok: true });
    const r2 = await handleAdminContact(req('POST', '/api/admin/contact/1/resolve', {}, w.admin), w.authStore, w.store, ctxAt(T0 + 999));
    expect(r2?.status).toBe(200);
    expect(w.store.rows[0]).toMatchObject({ resolvedAt: T0 + 100, resolvedBy: 1 });

    const resolved = await handleAdminContact(req('GET', '/api/admin/contact?state=resolved', undefined, w.admin), w.authStore, w.store, ctxAt(T0));
    const { messages } = (await resolved?.json()) as { messages: ContactMessageView[] };
    expect(messages.map((m) => m.id)).toEqual([1]);

    const missing = await handleAdminContact(req('POST', '/api/admin/contact/99/resolve', {}, w.admin), w.authStore, w.store, ctxAt(T0));
    expect(missing?.status).toBe(404);
  });
});
