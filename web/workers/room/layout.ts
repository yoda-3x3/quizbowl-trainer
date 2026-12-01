/**
 * Per-account card layout: the order of the cards on Practice home and on
 * your own profile, and which ones you hid. Private to the owner.
 *
 * Routes (dispatched from index.ts; signed-in only):
 *   GET /api/me/layout                          -> { layouts: { home?: Layout, profile?: Layout } }
 *   PUT /api/me/layout {surface, order, hidden} -> { layout }
 *
 * Card ids are short slugs the client defines; the server only checks their
 * shape and size, so a new card on the client needs no server change.
 */

import { requireUser, type AuthStore, type RequestContext } from './auth';

export const LAYOUT_SURFACES = ['home', 'profile'] as const;
export type LayoutSurface = (typeof LAYOUT_SURFACES)[number];

export interface StoredLayout {
  order: string[];
  hidden: string[];
}

export const LAYOUT_MAX_IDS = 40;
const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;

export interface LayoutDeps {
  auth: AuthStore;
  db: D1Database;
  ctx: RequestContext;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function isSurface(v: unknown): v is LayoutSurface {
  return typeof v === 'string' && (LAYOUT_SURFACES as readonly string[]).includes(v);
}

function idList(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > LAYOUT_MAX_IDS) return null;
  const out: string[] = [];
  for (const id of v) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** A layout from a request body or a stored row; null when malformed. */
export function parseLayout(v: unknown): StoredLayout | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const order = idList(r.order);
  const hidden = idList(r.hidden ?? []);
  if (!order || !hidden) return null;
  return { order, hidden };
}

export async function handleLayout(request: Request, deps: LayoutDeps): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== '/api/me/layout') return null;

  const user = await requireUser(request, deps.auth, deps.ctx.now);
  if (!user) return json({ error: 'not signed in' }, 401);

  if (request.method === 'GET') {
    const res = await deps.db
      .prepare('SELECT surface, layout FROM user_layout WHERE user_id = ?')
      .bind(user.id)
      .all<Record<string, unknown>>();
    const layouts: Partial<Record<LayoutSurface, StoredLayout>> = {};
    for (const r of res.results ?? []) {
      if (!isSurface(r.surface)) continue;
      let parsed: StoredLayout | null = null;
      try {
        parsed = parseLayout(JSON.parse(String(r.layout)));
      } catch {
        parsed = null;
      }
      if (parsed) layouts[r.surface] = parsed;
    }
    return json({ layouts });
  }

  if (request.method === 'PUT' || request.method === 'POST') {
    let body: Record<string, unknown> | null = null;
    try {
      const b = (await request.json()) as unknown;
      body = b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    if (!body || !isSurface(body.surface)) return json({ error: 'unknown surface' }, 400);
    const layout = parseLayout(body);
    if (!layout) return json({ error: 'invalid layout' }, 400);
    await deps.db
      .prepare(
        `INSERT INTO user_layout (user_id, surface, layout, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, surface) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at`,
      )
      .bind(user.id, body.surface, JSON.stringify(layout), deps.ctx.now)
      .run();
    return json({ layout });
  }

  return json({ error: 'method not allowed' }, 405);
}
