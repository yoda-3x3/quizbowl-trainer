/**
 * Teams: the school/club team a user plays for (one per person, optional).
 *
 * Routes (dispatched from index.ts):
 *   GET  /api/teams?q=                 -> approved teams, public, <= 50
 *   GET  /api/teams/me                 -> my team + my pending request (signed in)
 *   POST /api/teams/me {teamId|null}   -> join an approved team or leave; withdraws a pending request
 *   POST /api/teams/requests {name, city?, region?} -> "my team isn't listed" (replaces a pending one)
 *   GET  /api/admin/teams?status=pending|approved
 *   POST /api/admin/teams/:id/approve | /reject | /merge {intoId} | /rename {name}
 *
 * Member counts include every account on the team; nothing here looks at
 * users.role, so a team reads the same whoever is on it.
 */

import { requireUser, type AuthStore, type RequestContext } from './auth';
import type { HubPublisher, TeamRef } from './chatTypes';
import {
  checkTeamName,
  createTeamRequest,
  findApprovedTeam,
  findApprovedTeamByName,
  parseTeamRequest,
  setUserTeam,
  teamIdOf,
  type TeamRequestInput,
  type TeamRequestView,
} from './teamCore';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TeamStatus = 'pending' | 'approved' | 'rejected';

export interface TeamListEntry {
  id: number;
  name: string;
  city: string | null;
  region: string | null;
  memberCount: number;
}

export interface AdminTeamEntry extends TeamListEntry {
  status: TeamStatus;
  requestedBy: { userId: number; username: string } | null;
  createdAt: number;
}

export interface TeamRow {
  id: number;
  name: string;
  city: string | null;
  region: string | null;
  status: TeamStatus;
  requestedBy: number | null;
  mergedInto: number | null;
  createdAt: number;
}

export interface TeamStore {
  listApproved(q: string, limit: number): Promise<TeamListEntry[]>;
  listAdmin(status: 'pending' | 'approved', limit: number): Promise<AdminTeamEntry[]>;
  getTeam(id: number): Promise<TeamRow | null>;
  findApproved(id: number): Promise<TeamRef | null>;
  findApprovedByName(name: string): Promise<TeamRef | null>;
  myState(userId: number): Promise<{ team: TeamRef | null; request: TeamRequestView | null }>;
  setUserTeam(userId: number, teamId: number | null): Promise<void>;
  createRequest(userId: number, req: TeamRequestInput, now: number): Promise<TeamRequestView>;
  /** Ids of users whose team_id is this team. */
  memberIds(teamId: number): Promise<number[]>;
  /** Ids of users whose pending request is this team row. */
  requesterIds(teamId: number): Promise<number[]>;
  approve(id: number, adminId: number, now: number): Promise<void>;
  reject(id: number, adminId: number, now: number): Promise<void>;
  merge(id: number, intoId: number, adminId: number, now: number): Promise<void>;
  rename(id: number, name: string): Promise<void>;
}

export const TEAM_LIST_MAX = 50;
export const ADMIN_TEAM_LIST_MAX = 500;

// ---------------------------------------------------------------------------
// D1 store
// ---------------------------------------------------------------------------

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function strOrNull(v: unknown): string | null {
  return v == null ? null : String(v);
}

function statusOf(v: unknown): TeamStatus {
  return v === 'pending' || v === 'rejected' ? v : 'approved';
}

function rowToTeam(r: Record<string, unknown>): TeamRow {
  return {
    id: num(r.id),
    name: String(r.name ?? ''),
    city: strOrNull(r.city),
    region: strOrNull(r.region),
    status: statusOf(r.status),
    requestedBy: r.requested_by == null ? null : num(r.requested_by),
    mergedInto: r.merged_into == null ? null : num(r.merged_into),
    createdAt: num(r.created_at),
  };
}

/** Escapes LIKE wildcards so a search for "100%" means the characters. */
function likePrefix(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`) + '%';
}

export function d1TeamStore(db: D1Database): TeamStore {
  const ids = async (sql: string, id: number): Promise<number[]> => {
    const res = await db.prepare(sql).bind(id).all<Record<string, unknown>>();
    return (res.results ?? []).map((r) => num(r.id));
  };

  return {
    async listApproved(q, limit) {
      const base = `SELECT t.id, t.name, t.city, t.region,
                           (SELECT COUNT(*) FROM users u WHERE u.team_id = t.id) AS member_count
                      FROM teams t
                     WHERE t.status = 'approved'`;
      const stmt = q
        ? db
            .prepare(
              `${base}
                 AND (t.name LIKE ?1 ESCAPE '\\' OR t.name LIKE ?2 ESCAPE '\\' OR t.city LIKE ?1 ESCAPE '\\')
               ORDER BY (t.name LIKE ?1 ESCAPE '\\') DESC, t.name COLLATE NOCASE
               LIMIT ?3`,
            )
            .bind(likePrefix(q), '% ' + likePrefix(q), limit)
        : db.prepare(`${base} ORDER BY t.name COLLATE NOCASE LIMIT ?1`).bind(limit);
      const res = await stmt.all<Record<string, unknown>>();
      return (res.results ?? []).map((r) => ({
        id: num(r.id),
        name: String(r.name ?? ''),
        city: strOrNull(r.city),
        region: strOrNull(r.region),
        memberCount: num(r.member_count),
      }));
    },

    async listAdmin(status, limit) {
      const res = await db
        .prepare(
          `SELECT t.id, t.name, t.city, t.region, t.status, t.created_at,
                  t.requested_by, ru.username AS requested_by_username,
                  (SELECT COUNT(*) FROM users u WHERE u.team_id = t.id) AS member_count
             FROM teams t
             LEFT JOIN users ru ON ru.id = t.requested_by
            WHERE t.status = ?
            ORDER BY ${status === 'pending' ? 't.created_at ASC' : 't.name COLLATE NOCASE'}
            LIMIT ?`,
        )
        .bind(status, limit)
        .all<Record<string, unknown>>();
      return (res.results ?? []).map((r) => ({
        id: num(r.id),
        name: String(r.name ?? ''),
        city: strOrNull(r.city),
        region: strOrNull(r.region),
        status: statusOf(r.status),
        requestedBy:
          r.requested_by == null
            ? null
            : { userId: num(r.requested_by), username: String(r.requested_by_username ?? '') },
        memberCount: num(r.member_count),
        createdAt: num(r.created_at),
      }));
    },

    async getTeam(id) {
      const row = await db
        .prepare(
          'SELECT id, name, city, region, status, requested_by, merged_into, created_at FROM teams WHERE id = ?',
        )
        .bind(id)
        .first<Record<string, unknown>>();
      return row ? rowToTeam(row) : null;
    },

    findApproved: (id) => findApprovedTeam(db, id),
    findApprovedByName: (name) => findApprovedTeamByName(db, name),

    async myState(userId) {
      const row = await db
        .prepare(
          `SELECT t.id AS team_id, t.name AS team_name,
                  r.id AS req_id, r.name AS req_name, r.city AS req_city, r.region AS req_region, r.status AS req_status
             FROM users u
             LEFT JOIN teams t ON t.id = u.team_id AND t.status = 'approved'
             LEFT JOIN teams r ON r.id = u.team_request_id AND r.status = 'pending'
            WHERE u.id = ?`,
        )
        .bind(userId)
        .first<Record<string, unknown>>();
      if (!row) return { team: null, request: null };
      return {
        team: row.team_id == null ? null : { id: num(row.team_id), name: String(row.team_name) },
        request:
          row.req_id == null
            ? null
            : {
                id: num(row.req_id),
                name: String(row.req_name),
                city: strOrNull(row.req_city),
                region: strOrNull(row.req_region),
                status: statusOf(row.req_status),
              },
      };
    },

    setUserTeam: (userId, teamId) => setUserTeam(db, userId, teamId),
    createRequest: (userId, req, now) => createTeamRequest(db, userId, req, now),

    memberIds: (teamId) => ids('SELECT id FROM users WHERE team_id = ?', teamId),
    requesterIds: (teamId) => ids('SELECT id FROM users WHERE team_request_id = ?', teamId),

    async approve(id, adminId, now) {
      await db.batch([
        db
          .prepare(
            "UPDATE teams SET status = 'approved', reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'",
          )
          .bind(adminId, now, id),
        db
          .prepare('UPDATE users SET team_id = ?, team_request_id = NULL WHERE team_request_id = ?')
          .bind(id, id),
      ]);
    },

    async reject(id, adminId, now) {
      await db.batch([
        db
          .prepare(
            "UPDATE teams SET status = 'rejected', reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'",
          )
          .bind(adminId, now, id),
        db.prepare('UPDATE users SET team_request_id = NULL WHERE team_request_id = ?').bind(id),
      ]);
    },

    async merge(id, intoId, adminId, now) {
      await db.batch([
        db
          .prepare(
            "UPDATE teams SET status = 'rejected', merged_into = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?",
          )
          .bind(intoId, adminId, now, id),
        db
          .prepare('UPDATE users SET team_id = ?, team_request_id = NULL WHERE team_request_id = ?')
          .bind(intoId, id),
        db.prepare('UPDATE users SET team_id = ? WHERE team_id = ?').bind(intoId, id),
      ]);
    },

    async rename(id, name) {
      await db.prepare('UPDATE teams SET name = ? WHERE id = ?').bind(name, id).run();
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export interface TeamDeps {
  auth: AuthStore;
  store: TeamStore;
  ctx: RequestContext;
  /** Optional: tells affected users to refetch their group list. */
  hub?: HubPublisher;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function notifyGroups(deps: TeamDeps, userIds: number[]): Promise<void> {
  const targets = [...new Set(userIds)];
  if (!deps.hub || targets.length === 0) return;
  try {
    await deps.hub.publish({ targets, event: { t: 'groups' } });
  } catch (err) {
    console.error('teams hub publish failed', err);
  }
}

async function handleList(request: Request, deps: TeamDeps): Promise<Response> {
  const raw = new URL(request.url).searchParams.get('q') ?? '';
  const q = raw.replace(/\s+/g, ' ').trim().slice(0, 60);
  return json({ teams: await deps.store.listApproved(q, TEAM_LIST_MAX) });
}

async function handleGetMe(request: Request, deps: TeamDeps): Promise<Response> {
  const me = await requireUser(request, deps.auth, deps.ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);
  return json(await deps.store.myState(me.id));
}

async function handleSetMe(request: Request, deps: TeamDeps): Promise<Response> {
  const me = await requireUser(request, deps.auth, deps.ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);
  const body = await readBody(request);
  if (!body || !('teamId' in body)) return json({ error: 'teamId is required' }, 400);
  let team: TeamRef | null = null;
  if (body.teamId !== null) {
    const id = teamIdOf(body.teamId);
    team = id === null ? null : await deps.store.findApproved(id);
    if (!team) return json({ error: 'Pick a team from the list.' }, 400);
  }
  const before = await deps.store.myState(me.id);
  await deps.store.setUserTeam(me.id, team ? team.id : null);
  if (before.team?.id !== team?.id) await notifyGroups(deps, [me.id]);
  return json({ team });
}

async function handleRequest(request: Request, deps: TeamDeps): Promise<Response> {
  const me = await requireUser(request, deps.auth, deps.ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);
  const parsed = parseTeamRequest(await readBody(request));
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const existing = await deps.store.findApprovedByName(parsed.value.name);
  if (existing) return json({ error: 'That team is already listed.', team: existing }, 409);
  const req = await deps.store.createRequest(me.id, parsed.value, deps.ctx.now);
  return json({ request: req });
}

/**
 * Handles /api/teams and /api/teams/*. Returns null for anything else so the
 * caller can fall through.
 */
export async function handleTeams(request: Request, deps: TeamDeps): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path === '/api/teams') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    return handleList(request, deps);
  }
  if (path === '/api/teams/me') {
    if (request.method === 'GET') return handleGetMe(request, deps);
    if (request.method === 'POST') return handleSetMe(request, deps);
    return json({ error: 'method not allowed' }, 405);
  }
  if (path === '/api/teams/requests') {
    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    return handleRequest(request, deps);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

async function adminTeam(
  deps: TeamDeps,
  id: number,
): Promise<TeamRow | Response> {
  const team = await deps.store.getTeam(id);
  return team ?? json({ error: 'team not found' }, 404);
}

/**
 * Handles /api/admin/teams[/...]. Every route is admin-only (401 signed out,
 * 403 for anyone else). Returns null for paths outside /api/admin/teams.
 */
export async function handleAdminTeams(request: Request, deps: TeamDeps): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== '/api/admin/teams' && !path.startsWith('/api/admin/teams/')) return null;

  const me = await requireUser(request, deps.auth, deps.ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);
  if (me.role !== 'admin') return json({ error: 'admin only' }, 403);

  if (path === '/api/admin/teams') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const s = new URL(request.url).searchParams.get('status');
    const status = s === 'approved' ? 'approved' : 'pending';
    return json({ teams: await deps.store.listAdmin(status, ADMIN_TEAM_LIST_MAX) });
  }

  const m = /^\/api\/admin\/teams\/(\d+)\/(approve|reject|merge|rename)$/.exec(path);
  if (!m) return json({ error: 'not found' }, 404);
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const id = teamIdOf(Number(m[1]));
  if (id === null) return json({ error: 'team not found' }, 404);
  const team = await adminTeam(deps, id);
  if (team instanceof Response) return team;
  const now = deps.ctx.now;

  switch (m[2]) {
    case 'approve': {
      if (team.status !== 'pending') return json({ error: 'Only pending requests can be approved.' }, 409);
      const clash = await deps.store.findApprovedByName(team.name);
      if (clash) return json({ error: 'A team with that name is already listed. Merge or rename instead.', team: clash }, 409);
      const requesters = await deps.store.requesterIds(id);
      await deps.store.approve(id, me.id, now);
      await notifyGroups(deps, requesters);
      return json({ team: await deps.store.getTeam(id) });
    }
    case 'reject': {
      if (team.status !== 'pending') return json({ error: 'Only pending requests can be rejected.' }, 409);
      await deps.store.reject(id, me.id, now);
      return json({ team: await deps.store.getTeam(id) });
    }
    case 'merge': {
      const body = await readBody(request);
      const intoId = teamIdOf(body?.intoId);
      if (intoId === null) return json({ error: 'intoId is required' }, 400);
      if (intoId === id) return json({ error: 'Cannot merge a team into itself.' }, 400);
      if (team.status === 'rejected') return json({ error: 'That team was already closed.' }, 409);
      const into = await deps.store.findApproved(intoId);
      if (!into) return json({ error: 'Merge target must be an approved team.' }, 400);
      const affected = [...(await deps.store.requesterIds(id)), ...(await deps.store.memberIds(id))];
      await deps.store.merge(id, intoId, me.id, now);
      await notifyGroups(deps, affected);
      return json({ team: await deps.store.getTeam(id), into });
    }
    case 'rename': {
      const body = await readBody(request);
      const checked = checkTeamName(body?.name);
      if ('error' in checked) return json({ error: checked.error }, 400);
      if (team.status === 'approved') {
        const clash = await deps.store.findApprovedByName(checked.name);
        if (clash && clash.id !== id) return json({ error: 'A team with that name is already listed.', team: clash }, 409);
      }
      await deps.store.rename(id, checked.name);
      if (team.status === 'approved') await notifyGroups(deps, await deps.store.memberIds(id));
      return json({ team: await deps.store.getTeam(id) });
    }
  }
  return json({ error: 'not found' }, 404);
}
