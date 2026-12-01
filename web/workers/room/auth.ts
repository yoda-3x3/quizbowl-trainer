/**
 * Auth endpoints for the Rooms Worker.
 *
 * The routes are POST signup, signin, signout, accept-terms and tour-done, and
 * GET me. They
 * live here so the Durable Object code in room.ts stays focused on rooms; the
 * entry worker in index.ts dispatches /api/auth/* to handleAuth().
 *
 * The D1 database is wrapped in a small AuthStore interface so the endpoints
 * can be tested against a plain in-memory shim without pulling a Workers test
 * harness into the worker tsconfig.
 */

import { hash, verify } from './password';
import { TOS_VERSION, ageGateError } from './terms';
import type { TeamRef } from './chatTypes';
import {
  createTeamRequest,
  findApprovedTeam,
  findApprovedTeamByName,
  parseTeamRequest,
  setUserTeam,
  teamIdOf,
  type TeamRequestInput,
} from './teamCore';
import {
  SESSION_TTL_MS,
  newSessionToken,
  parseSessionCookie,
  serializeClearedSessionCookie,
  serializeSessionCookie,
} from './session';

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

export type Role = 'user' | 'admin';

export interface StoredUser {
  id: number;
  username: string;
  pwHash: string;
  role: Role;
  createdAt: number;
  bannedAt: number | null;
  /** An AI player account (users.role = 'bot'). Only admins ever see this. */
  isBot?: boolean;
  /** TOS_VERSION last accepted (users.tos_version), null if never. */
  tosVersion?: string | null;
  /** users.tour_done_at, null until the walkthrough is finished or skipped. */
  tourDoneAt?: number | null;
  /** Asked at signup only; null for accounts made before the age gate. */
  birthYear?: number | null;
}

export interface PublicUser {
  id: number;
  username: string;
  role: Role;
}

/**
 * The signed-in user's own view of their account, returned by signup, signin
 * and me. PublicUser stays as-is because other modules embed it.
 */
export interface AccountUser extends PublicUser {
  tosVersion: string | null;
  tourDone: boolean;
}

/** Terms fields stored with a new account. */
export interface SignupTerms {
  tosVersion: string;
  tosAcceptedAt: number;
  birthYear: number;
}

export interface StoredSession {
  userId: number;
  expiresAt: number;
}

/**
 * The storage shape the auth endpoints need. The production implementation is
 * built from a D1Database with `d1Store()`; tests pass a plain in-memory map.
 */
export interface AuthStore {
  countUsers(): Promise<number>;
  findUserByUsername(username: string): Promise<StoredUser | null>;
  findUserById(id: number): Promise<StoredUser | null>;
  createUser(
    username: string,
    pwHash: string,
    role: Role,
    createdAt: number,
    terms?: SignupTerms,
  ): Promise<number>;
  /** Records that a user accepted `version` at `at`. Optional for test doubles. */
  setTosAccepted?(userId: number, version: string, at: number): Promise<void>;
  /** Records that a user finished (or skipped) the walkthrough. Optional for test doubles. */
  setTourDone?(userId: number, at: number): Promise<void>;
  /** Team lookups and writes for signup's optional team fields. Optional for test doubles. */
  findApprovedTeam?(id: number): Promise<TeamRef | null>;
  findApprovedTeamByName?(name: string): Promise<TeamRef | null>;
  setUserTeam?(userId: number, teamId: number | null): Promise<void>;
  createTeamRequest?(userId: number, req: TeamRequestInput, now: number): Promise<unknown>;
  createSession(
    token: string,
    userId: number,
    createdAt: number,
    expiresAt: number,
  ): Promise<void>;
  findSession(token: string): Promise<StoredSession | null>;
  deleteSession(token: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const USERNAME_RE = /^[a-z0-9_]+$/i;
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;
export const PASSWORD_MIN = 8;

export function validateUsername(u: unknown): string | null {
  if (typeof u !== 'string') return 'Username is required.';
  if (u.length < USERNAME_MIN)
    return `Username must be at least ${USERNAME_MIN} characters.`;
  if (u.length > USERNAME_MAX)
    return `Username cannot exceed ${USERNAME_MAX} characters.`;
  if (!USERNAME_RE.test(u))
    return 'Username may only contain letters, digits and underscores.';
  return null;
}

export function validatePassword(p: unknown): string | null {
  if (typeof p !== 'string') return 'Password is required.';
  if (p.length < PASSWORD_MIN)
    return `Password must be at least ${PASSWORD_MIN} characters.`;
  return null;
}

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------

export const RATE_LIMIT_MAX = 10;
export const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

interface Bucket {
  count: number;
  resetAt: number;
}

/** Per-isolate bucket. A cold start resets it, which is fine for brute-force blunting. */
const buckets = new Map<string, Bucket>();

/** True if the request should be allowed; false if it should 429. */
export function rateLimit(key: string, now: number, max: number = RATE_LIMIT_MAX): boolean {
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (b.count >= max) return false;
  b.count += 1;
  return true;
}

/** For tests. */
export function __resetRateLimit(): void {
  buckets.clear();
}

// ---------------------------------------------------------------------------
// D1-backed store
// ---------------------------------------------------------------------------

/**
 * Rows coming back from D1 are untyped. This helper narrows a value to a
 * number without throwing on a missing column.
 */
function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function roleOf(v: unknown): Role {
  return v === 'admin' ? 'admin' : 'user';
}

/** Builds an AuthStore around a Cloudflare D1Database. */
export function d1Store(db: D1Database): AuthStore {
  return {
    async countUsers() {
      const row = await db
        .prepare("SELECT COUNT(*) AS c FROM users WHERE role != 'bot'")
        .first<{ c: number }>();
      return row ? num(row.c) : 0;
    },

    async findUserByUsername(username) {
      const row = await db
        .prepare(
          'SELECT id, username, pw_hash, role, created_at, banned_at, tos_version, tour_done_at, birth_year FROM users WHERE username = ?',
        )
        .bind(username)
        .first<Record<string, unknown>>();
      if (!row) return null;
      return {
        id: num(row.id),
        username: String(row.username),
        pwHash: String(row.pw_hash),
        role: roleOf(row.role),
        isBot: row.role === 'bot',
        createdAt: num(row.created_at),
        bannedAt: row.banned_at == null ? null : num(row.banned_at),
        tosVersion: row.tos_version == null ? null : String(row.tos_version),
        tourDoneAt: row.tour_done_at == null ? null : num(row.tour_done_at),
        birthYear: row.birth_year == null ? null : num(row.birth_year),
      };
    },

    async findUserById(id) {
      const row = await db
        .prepare(
          'SELECT id, username, pw_hash, role, created_at, banned_at, tos_version, tour_done_at, birth_year FROM users WHERE id = ?',
        )
        .bind(id)
        .first<Record<string, unknown>>();
      if (!row) return null;
      return {
        id: num(row.id),
        username: String(row.username),
        pwHash: String(row.pw_hash),
        role: roleOf(row.role),
        isBot: row.role === 'bot',
        createdAt: num(row.created_at),
        bannedAt: row.banned_at == null ? null : num(row.banned_at),
        tosVersion: row.tos_version == null ? null : String(row.tos_version),
        tourDoneAt: row.tour_done_at == null ? null : num(row.tour_done_at),
        birthYear: row.birth_year == null ? null : num(row.birth_year),
      };
    },

    async createUser(username, pwHash, role, createdAt, terms) {
      const res = await db
        .prepare(
          'INSERT INTO users (username, pw_hash, role, created_at, tos_version, tos_accepted_at, birth_year) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(
          username,
          pwHash,
          role,
          createdAt,
          terms?.tosVersion ?? null,
          terms?.tosAcceptedAt ?? null,
          terms?.birthYear ?? null,
        )
        .run();
      const meta = (res as { meta?: { last_row_id?: number } }).meta;
      return num(meta?.last_row_id);
    },

    async setTosAccepted(userId, version, at) {
      await db
        .prepare('UPDATE users SET tos_version = ?, tos_accepted_at = ? WHERE id = ?')
        .bind(version, at, userId)
        .run();
    },

    async setTourDone(userId, at) {
      await db
        .prepare('UPDATE users SET tour_done_at = ? WHERE id = ?')
        .bind(at, userId)
        .run();
    },

    findApprovedTeam: (id) => findApprovedTeam(db, id),
    findApprovedTeamByName: (name) => findApprovedTeamByName(db, name),
    setUserTeam: (userId, teamId) => setUserTeam(db, userId, teamId),
    createTeamRequest: (userId, req, now) => createTeamRequest(db, userId, req, now),

    async createSession(token, userId, createdAt, expiresAt) {
      await db
        .prepare(
          'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
        )
        .bind(token, userId, createdAt, expiresAt)
        .run();
    },

    async findSession(token) {
      const row = await db
        .prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?')
        .bind(token)
        .first<Record<string, unknown>>();
      if (!row) return null;
      return {
        userId: num(row.user_id),
        expiresAt: num(row.expires_at),
      };
    },

    async deleteSession(token) {
      await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    },
  };
}

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

export interface RequestContext {
  /** Lower-cased client IP used for rate-limit keying. */
  ip: string;
  /** Edge colo, so the same IP hitting two colos has two buckets. */
  colo: string;
  /** Milliseconds since the epoch. */
  now: number;
}

function json(body: unknown, status = 200, extra?: HeadersInit): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (extra) {
    for (const [k, v] of new Headers(extra).entries()) headers.append(k, v);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

interface Credentials {
  username: string;
  password: string;
  /** The whole parsed body, for signup's extra fields. */
  body: Record<string, unknown>;
}

async function readCredentials(request: Request): Promise<Credentials | null> {
  try {
    const body = (await request.json()) as unknown;
    if (!body || typeof body !== 'object') return null;
    const b = body as Record<string, unknown>;
    const username = typeof b.username === 'string' ? b.username : '';
    const password = typeof b.password === 'string' ? b.password : '';
    return { username, password, body: b };
  } catch {
    return null;
  }
}

function toPublicUser(u: StoredUser): PublicUser {
  return { id: u.id, username: u.username, role: u.role };
}

function toAccountUser(u: StoredUser): AccountUser {
  return {
    ...toPublicUser(u),
    tosVersion: u.tosVersion ?? null,
    tourDone: u.tourDoneAt != null,
  };
}

async function authenticateStored(
  request: Request,
  store: AuthStore,
  now: number,
): Promise<{ user: StoredUser; token: string } | null> {
  const token = parseSessionCookie(request.headers.get('cookie'));
  if (!token) return null;
  const session = await store.findSession(token);
  if (!session) return null;
  if (session.expiresAt <= now) return null;
  const user = await store.findUserById(session.userId);
  if (!user) return null;
  if (user.bannedAt != null) return null;
  return { user, token };
}

/** Looks up the user that owns the session cookie on a request, or null. */
export async function authenticate(
  request: Request,
  store: AuthStore,
  now: number,
): Promise<{ user: PublicUser; token: string } | null> {
  const auth = await authenticateStored(request, store, now);
  return auth ? { user: toPublicUser(auth.user), token: auth.token } : null;
}

/**
 * Same as `authenticate` but returns just the public user (or null). A thin
 * convenience over `authenticate()` for routes that need the signed-in user but
 * do not need the cookie token itself; other modules (tournaments.ts) use this
 * so session resolution lives in exactly one place.
 */
export async function requireUser(
  request: Request,
  store: AuthStore,
  now: number,
): Promise<PublicUser | null> {
  const auth = await authenticate(request, store, now);
  return auth ? auth.user : null;
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

type SignupTeam =
  | { kind: 'none' }
  | { kind: 'team'; team: TeamRef }
  | { kind: 'request'; request: TeamRequestInput };

/**
 * Signup's optional team: `teamId` (an approved team) or `teamRequest`
 * ({ name, city?, region? }, "my team isn't listed"). Checked before the
 * account exists so a bad choice stores nothing.
 */
async function readSignupTeam(
  body: Record<string, unknown>,
  store: AuthStore,
): Promise<SignupTeam | { error: string; status: number }> {
  const hasId = body.teamId !== undefined && body.teamId !== null;
  const hasReq = body.teamRequest !== undefined && body.teamRequest !== null;
  if (hasId && hasReq) return { error: 'Pick a team or request a new one, not both.', status: 400 };
  if (hasId) {
    const id = teamIdOf(body.teamId);
    const team = id !== null && store.findApprovedTeam ? await store.findApprovedTeam(id) : null;
    if (!team) return { error: 'Pick a team from the list.', status: 400 };
    return { kind: 'team', team };
  }
  if (hasReq) {
    const parsed = parseTeamRequest(body.teamRequest);
    if (!parsed.ok) return { error: parsed.error, status: 400 };
    if (!store.createTeamRequest) return { error: 'not available', status: 500 };
    const listed = store.findApprovedTeamByName
      ? await store.findApprovedTeamByName(parsed.value.name)
      : null;
    if (listed) return { error: 'That team is already listed.', status: 409 };
    return { kind: 'request', request: parsed.value };
  }
  return { kind: 'none' };
}

async function handleSignup(
  request: Request,
  store: AuthStore,
  ctx: RequestContext,
): Promise<Response> {
  const creds = await readCredentials(request);
  if (!creds) return json({ error: 'invalid body' }, 400);

  const uErr = validateUsername(creds.username);
  if (uErr) return json({ error: uErr }, 400);
  const pErr = validatePassword(creds.password);
  if (pErr) return json({ error: pErr }, 400);

  // Terms and the age gate run before any write: an under-13 signup stores nothing.
  if (creds.body.acceptTerms !== true)
    return json({ error: 'You need to agree to the Terms of Service.' }, 400);
  const birthYear = creds.body.birthYear;
  const ageErr = ageGateError(birthYear, ctx.now);
  if (ageErr) return json({ error: ageErr }, 400);

  const team = await readSignupTeam(creds.body, store);
  if ('error' in team) return json({ error: team.error }, team.status);

  const existing = await store.findUserByUsername(creds.username);
  if (existing) return json({ error: 'username taken' }, 409);

  // Seed path: the first account on the system is the admin.
  const existingCount = await store.countUsers();
  const role: Role = existingCount === 0 ? 'admin' : 'user';

  const pwHash = await hash(creds.password);
  const id = await store.createUser(creds.username, pwHash, role, ctx.now, {
    tosVersion: TOS_VERSION,
    tosAcceptedAt: ctx.now,
    birthYear: birthYear as number,
  });
  if (team.kind === 'team' && store.setUserTeam) await store.setUserTeam(id, team.team.id);
  if (team.kind === 'request' && store.createTeamRequest)
    await store.createTeamRequest(id, team.request, ctx.now);

  const token = newSessionToken();
  await store.createSession(token, id, ctx.now, ctx.now + SESSION_TTL_MS);

  return json(
    {
      user: {
        id,
        username: creds.username,
        role,
        tosVersion: TOS_VERSION,
        tourDone: false,
      } satisfies AccountUser,
    },
    200,
    { 'set-cookie': serializeSessionCookie(token) },
  );
}

async function handleSignin(
  request: Request,
  store: AuthStore,
  ctx: RequestContext,
): Promise<Response> {
  const creds = await readCredentials(request);
  if (!creds) return json({ error: 'invalid body' }, 400);

  if (typeof creds.username !== 'string' || creds.username.length === 0) {
    return json({ error: 'invalid credentials' }, 401);
  }

  const rateKey = `${ctx.colo}:${ctx.ip}:${creds.username.toLowerCase()}`;
  if (!rateLimit(rateKey, ctx.now)) {
    return json({ error: 'too many attempts, try again later' }, 429);
  }

  const user = await store.findUserByUsername(creds.username);
  if (!user) {
    // Spend the time anyway so a timing side channel does not distinguish a
    // missing user from a bad password.
    await verify(creds.password, 'pbkdf2$1$AAAA$AAAA');
    return json({ error: 'invalid credentials' }, 401);
  }
  const ok = await verify(creds.password, user.pwHash);
  if (!ok) return json({ error: 'invalid credentials' }, 401);
  if (user.bannedAt != null)
    return json({ error: 'account is not available' }, 403);

  const token = newSessionToken();
  await store.createSession(token, user.id, ctx.now, ctx.now + SESSION_TTL_MS);

  return json({ user: toAccountUser(user) }, 200, {
    'set-cookie': serializeSessionCookie(token),
  });
}

async function handleSignout(
  request: Request,
  store: AuthStore,
): Promise<Response> {
  const token = parseSessionCookie(request.headers.get('cookie'));
  if (token) await store.deleteSession(token);
  return json({ ok: true }, 200, {
    'set-cookie': serializeClearedSessionCookie(),
  });
}

async function handleMe(
  request: Request,
  store: AuthStore,
  ctx: RequestContext,
): Promise<Response> {
  const auth = await authenticateStored(request, store, ctx.now);
  if (!auth) return json({ error: 'not signed in' }, 401);
  return json({ user: toAccountUser(auth.user) });
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function handleAcceptTerms(
  request: Request,
  store: AuthStore,
  ctx: RequestContext,
): Promise<Response> {
  const auth = await authenticateStored(request, store, ctx.now);
  if (!auth) return json({ error: 'not signed in' }, 401);
  const body = await readJsonObject(request);
  if (body.version !== TOS_VERSION)
    return json({ error: 'Those terms are out of date. Reload and try again.' }, 400);
  if (!store.setTosAccepted) return json({ error: 'not available' }, 500);
  await store.setTosAccepted(auth.user.id, TOS_VERSION, ctx.now);
  return json({ ok: true });
}

async function handleTourDone(
  request: Request,
  store: AuthStore,
  ctx: RequestContext,
): Promise<Response> {
  const auth = await authenticateStored(request, store, ctx.now);
  if (!auth) return json({ error: 'not signed in' }, 401);
  if (!store.setTourDone) return json({ error: 'not available' }, 500);
  await store.setTourDone(auth.user.id, ctx.now);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/**
 * Handles an /api/auth/* request. Returns null for an unknown path so the
 * caller can fall through to its other routes.
 */
export async function handleAuth(
  request: Request,
  store: AuthStore,
  ctx: RequestContext,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/auth/signup') {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405);
    return handleSignup(request, store, ctx);
  }
  if (path === '/api/auth/signin') {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405);
    return handleSignin(request, store, ctx);
  }
  if (path === '/api/auth/signout') {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405);
    return handleSignout(request, store);
  }
  if (path === '/api/auth/me') {
    if (request.method !== 'GET')
      return json({ error: 'method not allowed' }, 405);
    return handleMe(request, store, ctx);
  }
  if (path === '/api/auth/accept-terms') {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405);
    return handleAcceptTerms(request, store, ctx);
  }
  if (path === '/api/auth/tour-done') {
    if (request.method !== 'POST')
      return json({ error: 'method not allowed' }, 405);
    return handleTourDone(request, store, ctx);
  }
  return null;
}
