/**
 * Contact & feedback messages for the Rooms Worker.
 *
 * Routes (mounted from index.ts):
 *   POST /api/contact                     -> { ok: true }   signed in or out
 *   GET  /api/admin/contact?state=open|resolved -> { messages: [...] } (admin-only)
 *   POST /api/admin/contact/:id/resolve   -> { ok: true }   (admin-only)
 *
 * Rate limits live entirely in D1: each message row carries a `client_key`,
 * and a send is refused (429) when that key already has too many rows inside
 * the last hour. Signed-in senders are keyed `u:<userId>` (10/hour);
 * signed-out senders are keyed `ip:<sha256 hex of the client IP>` (3/hour).
 * The raw IP is never stored.
 *
 * The `contact_messages` table comes from migration 0014. The data layer sits
 * behind `ContactStore`, built from D1 here and from an in-memory fake in tests.
 */

import { requireUser, type AuthStore, type RequestContext } from './auth';

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

export const CONTACT_KINDS = ['bug', 'idea', 'safety', 'other'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export type ContactState = 'open' | 'resolved';

export const CONTACT_BODY_MAX = 2000;
export const CONTACT_REPLY_TO_MAX = 200;
export const CONTACT_WINDOW_MS = 60 * 60 * 1000;
export const CONTACT_LIMIT_SIGNED_IN = 10;
export const CONTACT_LIMIT_SIGNED_OUT = 3;
/** Cap on how many rows one admin list call returns. */
export const CONTACT_LIST_LIMIT = 200;

/** Loose on purpose: something@something.tld, no spaces. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface NewContactMessage {
  userId: number | null;
  kind: ContactKind;
  body: string;
  replyTo: string | null;
  createdAt: number;
  clientKey: string;
}

export interface ContactMessageView {
  id: number;
  username: string | null;
  kind: ContactKind;
  body: string;
  replyTo: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface ContactStore {
  /** Rows with this client key created at or after `since`. */
  countSince(clientKey: string, since: number): Promise<number>;
  insert(msg: NewContactMessage): Promise<number>;
  list(state: ContactState, limit: number): Promise<ContactMessageView[]>;
  /** The message's resolved_at, or undefined when no such message exists. */
  findResolvedAt(id: number): Promise<number | null | undefined>;
  /** Marks a message resolved. Must leave an already-resolved row alone. */
  resolve(id: number, by: number, at: number): Promise<void>;
}

// ---------------------------------------------------------------------------
// D1 store
// ---------------------------------------------------------------------------

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function strOrNull(v: unknown): string | null {
  return v == null ? null : String(v);
}

function toKind(v: unknown): ContactKind {
  return (CONTACT_KINDS as readonly string[]).includes(String(v))
    ? (String(v) as ContactKind)
    : 'other';
}

export function d1ContactStore(db: D1Database): ContactStore {
  return {
    async countSince(clientKey, since) {
      const row = await db
        .prepare(
          'SELECT COUNT(*) AS c FROM contact_messages WHERE client_key = ? AND created_at >= ?',
        )
        .bind(clientKey, since)
        .first<{ c: number }>();
      return row ? num(row.c) : 0;
    },

    async insert(msg) {
      const res = await db
        .prepare(
          `INSERT INTO contact_messages (user_id, kind, body, reply_to, created_at, client_key)
             VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(msg.userId, msg.kind, msg.body, msg.replyTo, msg.createdAt, msg.clientKey)
        .run();
      return num(res.meta?.last_row_id);
    },

    async list(state, limit) {
      const where = state === 'open' ? 'c.resolved_at IS NULL' : 'c.resolved_at IS NOT NULL';
      const order = state === 'open' ? 'c.created_at DESC' : 'c.resolved_at DESC';
      const res = await db
        .prepare(
          `SELECT c.id, u.username, c.kind, c.body, c.reply_to, c.created_at, c.resolved_at
             FROM contact_messages c
             LEFT JOIN users u ON u.id = c.user_id
             WHERE ${where}
             ORDER BY ${order}, c.id DESC
             LIMIT ?`,
        )
        .bind(limit)
        .all<Record<string, unknown>>();
      return (res.results ?? []).map((r) => ({
        id: num(r.id),
        username: strOrNull(r.username),
        kind: toKind(r.kind),
        body: String(r.body ?? ''),
        replyTo: strOrNull(r.reply_to),
        createdAt: num(r.created_at),
        resolvedAt: numOrNull(r.resolved_at),
      }));
    },

    async findResolvedAt(id) {
      const row = await db
        .prepare('SELECT resolved_at FROM contact_messages WHERE id = ?')
        .bind(id)
        .first<Record<string, unknown>>();
      if (!row) return undefined;
      return numOrNull(row.resolved_at);
    },

    async resolve(id, by, at) {
      await db
        .prepare(
          'UPDATE contact_messages SET resolved_at = ?, resolved_by = ? WHERE id = ? AND resolved_at IS NULL',
        )
        .bind(at, by, id)
        .run();
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Lowercase hex SHA-256 of a string. */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

export type ParsedContact =
  | { ok: true; kind: ContactKind; body: string; replyTo: string | null }
  | { ok: false; error: string };

/** Validates a POST /api/contact body. Exported for tests. */
export function parseContactBody(raw: unknown): ParsedContact {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid body' };
  const b = raw as Record<string, unknown>;

  if (typeof b.kind !== 'string' || !(CONTACT_KINDS as readonly string[]).includes(b.kind)) {
    return { ok: false, error: 'Pick what this is about.' };
  }
  const body = typeof b.body === 'string' ? b.body.trim() : '';
  if (body.length === 0) return { ok: false, error: 'Write a message first.' };
  if (body.length > CONTACT_BODY_MAX) {
    return { ok: false, error: `Keep it under ${CONTACT_BODY_MAX} characters.` };
  }

  let replyTo: string | null = null;
  if (b.replyTo != null) {
    if (typeof b.replyTo !== 'string') return { ok: false, error: 'That email address doesn’t look right.' };
    const r = b.replyTo.trim();
    if (r.length > 0) {
      if (r.length > CONTACT_REPLY_TO_MAX || !EMAIL_RE.test(r)) {
        return { ok: false, error: 'That email address doesn’t look right.' };
      }
      replyTo = r;
    }
  }
  return { ok: true, kind: b.kind as ContactKind, body, replyTo };
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

/** POST /api/contact. Returns null for any other path. */
export async function handleContact(
  request: Request,
  authStore: AuthStore,
  store: ContactStore,
  ctx: RequestContext,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== '/api/contact') return null;
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: 'invalid body' }, 400);
  }
  const parsed = parseContactBody(raw);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const me = await requireUser(request, authStore, ctx.now).catch(() => null);
  const clientKey = me ? `u:${me.id}` : `ip:${await sha256Hex(ctx.ip)}`;
  const limit = me ? CONTACT_LIMIT_SIGNED_IN : CONTACT_LIMIT_SIGNED_OUT;

  const recent = await store.countSince(clientKey, ctx.now - CONTACT_WINDOW_MS);
  if (recent >= limit) {
    return json({ error: 'You’ve sent a lot of messages. Try again in an hour.' }, 429);
  }

  await store.insert({
    userId: me ? me.id : null,
    kind: parsed.kind,
    body: parsed.body,
    replyTo: parsed.replyTo,
    createdAt: ctx.now,
    clientKey,
  });
  return json({ ok: true });
}

/**
 * GET /api/admin/contact and POST /api/admin/contact/:id/resolve. Returns null
 * for any other path so the caller can fall through to the generic admin
 * dispatch.
 */
export async function handleAdminContact(
  request: Request,
  authStore: AuthStore,
  store: ContactStore,
  ctx: RequestContext,
): Promise<Response | null> {
  const url = new URL(request.url);
  const isList = url.pathname === '/api/admin/contact';
  const resolveMatch = /^\/api\/admin\/contact\/(\d+)\/resolve$/.exec(url.pathname);
  if (!isList && !resolveMatch) return null;

  const me = await requireUser(request, authStore, ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);
  if (me.role !== 'admin') return json({ error: 'admin only' }, 403);

  if (isList) {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const stateRaw = url.searchParams.get('state') ?? 'open';
    if (stateRaw !== 'open' && stateRaw !== 'resolved') {
      return json({ error: 'state must be "open" or "resolved"' }, 400);
    }
    const messages = await store.list(stateRaw, CONTACT_LIST_LIMIT);
    return json({ messages });
  }

  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const id = Number(resolveMatch?.[1]);
  const current = await store.findResolvedAt(id);
  if (current === undefined) return json({ error: 'message not found' }, 404);
  if (current === null) await store.resolve(id, me.id, ctx.now);
  return json({ ok: true });
}
