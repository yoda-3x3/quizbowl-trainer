/**
 * Endpoint tests for the auth module.
 *
 * Uses an in-memory AuthStore shim rather than a D1 test harness, since the
 * endpoints go through the store interface and the D1 adapter itself is a thin
 * SQL wrapper that only runs against the real binding.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  RATE_LIMIT_MAX,
  __resetRateLimit,
  authenticate,
  handleAuth,
  rateLimit,
  type AuthStore,
  type RequestContext,
  type Role,
  type SignupTerms,
  type StoredUser,
} from '../auth';
import { TOS_VERSION, ageGateError } from '../terms';
import { parseSessionCookie } from '../session';

class MemoryStore implements AuthStore {
  private nextId = 1;
  public users = new Map<number, StoredUser>();
  public sessions = new Map<number, { token: string; userId: number; createdAt: number; expiresAt: number }>();
  private sessionsByToken = new Map<string, { userId: number; createdAt: number; expiresAt: number }>();
  private nextSessionId = 1;

  async countUsers(): Promise<number> {
    return this.users.size;
  }

  async findUserByUsername(username: string): Promise<StoredUser | null> {
    for (const u of this.users.values()) {
      if (u.username === username) return { ...u };
    }
    return null;
  }

  async findUserById(id: number): Promise<StoredUser | null> {
    const u = this.users.get(id);
    return u ? { ...u } : null;
  }

  async createUser(
    username: string,
    pwHash: string,
    role: Role,
    createdAt: number,
    terms?: SignupTerms,
  ): Promise<number> {
    const id = this.nextId++;
    this.users.set(id, {
      id,
      username,
      pwHash,
      role,
      createdAt,
      bannedAt: null,
      tosVersion: terms?.tosVersion ?? null,
      tourDoneAt: null,
      birthYear: terms?.birthYear ?? null,
    });
    if (terms) this.tosAcceptedAt.set(id, terms.tosAcceptedAt);
    return id;
  }

  public tosAcceptedAt = new Map<number, number>();

  async setTosAccepted(userId: number, version: string, at: number): Promise<void> {
    const u = this.users.get(userId);
    if (u) u.tosVersion = version;
    this.tosAcceptedAt.set(userId, at);
  }

  async setTourDone(userId: number, at: number): Promise<void> {
    const u = this.users.get(userId);
    if (u) u.tourDoneAt = at;
  }

  async createSession(
    token: string,
    userId: number,
    createdAt: number,
    expiresAt: number,
  ): Promise<void> {
    this.sessions.set(this.nextSessionId++, { token, userId, createdAt, expiresAt });
    this.sessionsByToken.set(token, { userId, createdAt, expiresAt });
  }

  async findSession(token: string) {
    const s = this.sessionsByToken.get(token);
    return s ? { userId: s.userId, expiresAt: s.expiresAt } : null;
  }

  async deleteSession(token: string): Promise<void> {
    this.sessionsByToken.delete(token);
    for (const [k, v] of this.sessions.entries()) {
      if (v.token === token) this.sessions.delete(k);
    }
  }

  ban(id: number, at: number): void {
    const u = this.users.get(id);
    if (u) u.bannedAt = at;
  }
}

const NOW = 1_700_000_000_000;

function ctx(overrides: Partial<RequestContext> = {}): RequestContext {
  return { ip: '203.0.113.1', colo: 'ORD', now: NOW, ...overrides };
}

function req(method: string, path: string, body?: unknown, cookies?: string): Request {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookies) headers['cookie'] = cookies;
  return new Request(`https://x.example${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function sessionCookieOf(response: Response): string | null {
  const setCookie = response.headers.get('set-cookie');
  if (!setCookie) return null;
  return parseSessionCookie(setCookie);
}

afterEach(() => {
  __resetRateLimit();
});

// ---------------------------------------------------------------------------
// Validation + routing
// ---------------------------------------------------------------------------

describe('route dispatch', () => {
  it('returns null for an unknown path so the caller can fall through', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(req('GET', '/api/room'), store, ctx());
    expect(res).toBeNull();
  });

  it('405s a GET to /api/auth/signup', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(req('GET', '/api/auth/signup'), store, ctx());
    expect(res?.status).toBe(405);
  });
});

// ---------------------------------------------------------------------------
// Signup
// ---------------------------------------------------------------------------

describe('POST /api/auth/signup', () => {
  it('400s on a missing body', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(
      new Request('https://x.example/api/auth/signup', { method: 'POST' }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(400);
  });

  it('400s on a short password', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'short', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(400);
  });

  it('400s on a username with illegal characters', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'a lice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(400);
  });

  it('400s on a 2-character username', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'ab', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(400);
  });

  it('seeds the first user as admin and sets a session cookie', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(200);
    const token = sessionCookieOf(res as Response);
    expect(token).not.toBeNull();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const body = await (res as Response).json();
    expect(body).toEqual({
      user: { id: 1, username: 'alice', role: 'admin', tosVersion: TOS_VERSION, tourDone: false },
    });
    expect(store.users.get(1)?.role).toBe('admin');
  });

  it('second user is a plain user, not admin', async () => {
    const store = new MemoryStore();
    await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    const res = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'bob', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(200);
    const body = (await (res as Response).json()) as { user: { role: Role } };
    expect(body.user.role).toBe('user');
    expect(store.users.get(2)?.role).toBe('user');
  });

  it('409s on a taken username', async () => {
    const store = new MemoryStore();
    await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    const res = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(409);
  });
});

// ---------------------------------------------------------------------------
// Signin
// ---------------------------------------------------------------------------

async function seed(store: MemoryStore, now: number): Promise<void> {
  const res = await handleAuth(
    req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
    store,
    ctx({ now }),
  );
  expect(res?.status).toBe(200);
}

describe('POST /api/auth/signin', () => {
  it('signs in with the right credentials', async () => {
    const store = new MemoryStore();
    await seed(store, NOW);
    const res = await handleAuth(
      req('POST', '/api/auth/signin', { username: 'alice', password: 'password1' }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(200);
    const token = sessionCookieOf(res as Response);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
  });

  it('401s on a wrong password', async () => {
    const store = new MemoryStore();
    await seed(store, NOW);
    const res = await handleAuth(
      req('POST', '/api/auth/signin', { username: 'alice', password: 'wrongpass' }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(401);
  });

  it('401s on an unknown username', async () => {
    const store = new MemoryStore();
    await seed(store, NOW);
    const res = await handleAuth(
      req('POST', '/api/auth/signin', { username: 'bob', password: 'password1' }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(401);
  });

  it('403s a banned account on signin', async () => {
    const store = new MemoryStore();
    await seed(store, NOW);
    store.ban(1, NOW + 1000);
    const res = await handleAuth(
      req('POST', '/api/auth/signin', { username: 'alice', password: 'password1' }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(403);
  });

  it('rate-limits after 10 failed attempts and lets a fresh window through', async () => {
    const store = new MemoryStore();
    await seed(store, NOW);
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      const res = await handleAuth(
        req('POST', '/api/auth/signin', { username: 'alice', password: 'wrongpass' }),
        store,
        ctx(),
      );
      expect(res?.status).toBe(401);
    }
    const blocked = await handleAuth(
      req('POST', '/api/auth/signin', { username: 'alice', password: 'password1' }),
      store,
      ctx(),
    );
    expect(blocked?.status).toBe(429);

    // 11 minutes later the bucket is fresh.
    const later = await handleAuth(
      req('POST', '/api/auth/signin', { username: 'alice', password: 'password1' }),
      store,
      ctx({ now: NOW + 11 * 60 * 1000 }),
    );
    expect(later?.status).toBe(200);
  });

  it('counts different usernames in different buckets', async () => {
    const store = new MemoryStore();
    await seed(store, NOW);
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      await handleAuth(
        req('POST', '/api/auth/signin', { username: 'alice', password: 'wrong' }),
        store,
        ctx(),
      );
    }
    // A different username from the same IP + colo is fine.
    const res = await handleAuth(
      req('POST', '/api/auth/signin', { username: 'bob', password: 'anything1' }),
      store,
      ctx(),
    );
    expect(res?.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Signout + me
// ---------------------------------------------------------------------------

describe('POST /api/auth/signout', () => {
  it('clears the cookie and deletes the session row', async () => {
    const store = new MemoryStore();
    const signupRes = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    const token = sessionCookieOf(signupRes as Response) ?? '';
    expect(await store.findSession(token)).not.toBeNull();

    const res = await handleAuth(
      req('POST', '/api/auth/signout', undefined, `session=${token}`),
      store,
      ctx(),
    );
    expect(res?.status).toBe(200);
    expect((res as Response).headers.get('set-cookie')).toContain('Max-Age=0');
    expect(await store.findSession(token)).toBeNull();
  });

  it('signout without a cookie still 200s', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(req('POST', '/api/auth/signout'), store, ctx());
    expect(res?.status).toBe(200);
  });
});

describe('GET /api/auth/me', () => {
  it('401s without a session cookie', async () => {
    const store = new MemoryStore();
    const res = await handleAuth(req('GET', '/api/auth/me'), store, ctx());
    expect(res?.status).toBe(401);
  });

  it('returns the user for a valid session', async () => {
    const store = new MemoryStore();
    const signupRes = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    const token = sessionCookieOf(signupRes as Response) ?? '';
    const res = await handleAuth(
      req('GET', '/api/auth/me', undefined, `session=${token}`),
      store,
      ctx(),
    );
    expect(res?.status).toBe(200);
    const body = (await (res as Response).json()) as { user: { id: number; username: string; role: Role } };
    expect(body.user).toEqual({
      id: 1,
      username: 'alice',
      role: 'admin',
      tosVersion: TOS_VERSION,
      tourDone: false,
    });
  });

  it('401s when the session has expired', async () => {
    const store = new MemoryStore();
    const signupRes = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    const token = sessionCookieOf(signupRes as Response) ?? '';
    const far = NOW + 100 * 24 * 60 * 60 * 1000;
    const res = await handleAuth(
      req('GET', '/api/auth/me', undefined, `session=${token}`),
      store,
      ctx({ now: far }),
    );
    expect(res?.status).toBe(401);
  });

  it('401s when the backing user was banned', async () => {
    const store = new MemoryStore();
    const signupRes = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    const token = sessionCookieOf(signupRes as Response) ?? '';
    store.ban(1, NOW + 1000);
    const res = await handleAuth(
      req('GET', '/api/auth/me', undefined, `session=${token}`),
      store,
      ctx(),
    );
    expect(res?.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// authenticate() helper
// ---------------------------------------------------------------------------

describe('authenticate', () => {
  it('returns null without a cookie', async () => {
    const store = new MemoryStore();
    expect(await authenticate(req('GET', '/anything'), store, NOW)).toBeNull();
  });

  it('returns the user for a live session cookie', async () => {
    const store = new MemoryStore();
    const signupRes = await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    const token = sessionCookieOf(signupRes as Response) ?? '';
    const result = await authenticate(
      req('GET', '/anything', undefined, `session=${token}`),
      store,
      NOW,
    );
    expect(result?.user.username).toBe('alice');
    expect(result?.token).toBe(token);
  });
});

// ---------------------------------------------------------------------------
// Rate limiter in isolation
// ---------------------------------------------------------------------------

describe('rateLimit', () => {
  it('allows the first RATE_LIMIT_MAX attempts and blocks the next one', () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      expect(rateLimit('k', NOW)).toBe(true);
    }
    expect(rateLimit('k', NOW)).toBe(false);
  });

  it('resets after the window passes', () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) rateLimit('k', NOW);
    expect(rateLimit('k', NOW + 11 * 60 * 1000)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Terms of Service, age gate, onboarding tour
// ---------------------------------------------------------------------------

// NOW is in 2023, so a 13-year-old (by year) was born in 2010.
const NOW_YEAR = new Date(NOW).getUTCFullYear();

describe('ageGateError', () => {
  it('accepts exactly 13 by calendar year and rejects 12', () => {
    expect(ageGateError(NOW_YEAR - 13, NOW)).toBeNull();
    expect(ageGateError(NOW_YEAR - 12, NOW)).toBe('You must be at least 13 to make an account.');
  });

  it('rejects non-integers, the future and the implausible past', () => {
    for (const bad of [undefined, null, '2000', 2000.5, NaN, 1899, NOW_YEAR + 1]) {
      expect(ageGateError(bad, NOW)).toBe('Enter a valid birth year.');
    }
    expect(ageGateError(1900, NOW)).toBeNull();
  });
});

describe('signup terms and birth year', () => {
  async function signupWith(store: MemoryStore, extra: Record<string, unknown>) {
    const res = (await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', ...extra }),
      store,
      ctx(),
    )) as Response;
    return { res, body: (await res.json()) as { error?: string; user?: Record<string, unknown> } };
  }

  it('400s when acceptTerms is missing or not true, and stores nothing', async () => {
    for (const extra of [
      { birthYear: 2000 },
      { acceptTerms: false, birthYear: 2000 },
      { acceptTerms: 'yes', birthYear: 2000 },
    ]) {
      const store = new MemoryStore();
      const { res, body } = await signupWith(store, extra);
      expect(res.status).toBe(400);
      expect(body.error).toBe('You need to agree to the Terms of Service.');
      expect(store.users.size).toBe(0);
      expect(store.sessions.size).toBe(0);
    }
  });

  it('400s on a missing or bad birth year', async () => {
    for (const birthYear of [undefined, 'abc', 1850, NOW_YEAR + 5, 2001.5]) {
      const store = new MemoryStore();
      const { res, body } = await signupWith(store, { acceptTerms: true, birthYear });
      expect(res.status).toBe(400);
      expect(body.error).toBe('Enter a valid birth year.');
      expect(store.users.size).toBe(0);
    }
  });

  it('rejects an under-13 signup and stores nothing', async () => {
    const store = new MemoryStore();
    const { res, body } = await signupWith(store, { acceptTerms: true, birthYear: NOW_YEAR - 12 });
    expect(res.status).toBe(400);
    expect(body.error).toBe('You must be at least 13 to make an account.');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(store.users.size).toBe(0);
    expect(store.sessions.size).toBe(0);
  });

  it('allows someone exactly 13 by year', async () => {
    const store = new MemoryStore();
    const { res } = await signupWith(store, { acceptTerms: true, birthYear: NOW_YEAR - 13 });
    expect(res.status).toBe(200);
    expect(store.users.get(1)?.birthYear).toBe(NOW_YEAR - 13);
  });

  it('stores tos version, acceptance time and birth year on success', async () => {
    const store = new MemoryStore();
    const { res, body } = await signupWith(store, { acceptTerms: true, birthYear: 2007 });
    expect(res.status).toBe(200);
    expect(body.user).toMatchObject({ tosVersion: TOS_VERSION, tourDone: false });
    const u = store.users.get(1);
    expect(u?.tosVersion).toBe(TOS_VERSION);
    expect(u?.birthYear).toBe(2007);
    expect(store.tosAcceptedAt.get(1)).toBe(NOW);
  });
});

describe('accept-terms and tour-done', () => {
  const TOKEN = 'a'.repeat(64);

  async function signedInLegacyUser(store: MemoryStore): Promise<string> {
    // An account from before the Terms existed: no tos_version, no birth year.
    const id = await store.createUser('old', 'pbkdf2$1$AAAA$AAAA', 'user', NOW);
    await store.createSession(TOKEN, id, NOW, NOW + 60_000);
    return `session=${TOKEN}`;
  }

  async function me(store: MemoryStore, cookie: string) {
    const res = (await handleAuth(req('GET', '/api/auth/me', undefined, cookie), store, ctx())) as Response;
    expect(res.status).toBe(200);
    return ((await res.json()) as { user: Record<string, unknown> }).user;
  }

  it('me reports tosVersion null and tourDone false for a legacy account', async () => {
    const store = new MemoryStore();
    const cookie = await signedInLegacyUser(store);
    expect(await me(store, cookie)).toEqual({
      id: 1,
      username: 'old',
      role: 'user',
      tosVersion: null,
      tourDone: false,
    });
  });

  it('accept-terms records the current version', async () => {
    const store = new MemoryStore();
    const cookie = await signedInLegacyUser(store);
    const res = (await handleAuth(
      req('POST', '/api/auth/accept-terms', { version: TOS_VERSION }, cookie),
      store,
      ctx({ now: NOW + 5 }),
    )) as Response;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await me(store, cookie)).tosVersion).toBe(TOS_VERSION);
    expect(store.tosAcceptedAt.get(1)).toBe(NOW + 5);
  });

  it('accept-terms rejects a stale version and a signed-out caller', async () => {
    const store = new MemoryStore();
    const cookie = await signedInLegacyUser(store);
    const stale = (await handleAuth(
      req('POST', '/api/auth/accept-terms', { version: '2000-01-01' }, cookie),
      store,
      ctx(),
    )) as Response;
    expect(stale.status).toBe(400);
    expect((await me(store, cookie)).tosVersion).toBeNull();
    const anon = (await handleAuth(
      req('POST', '/api/auth/accept-terms', { version: TOS_VERSION }),
      store,
      ctx(),
    )) as Response;
    expect(anon.status).toBe(401);
  });

  it('tour-done flips tourDone and needs a session', async () => {
    const store = new MemoryStore();
    const cookie = await signedInLegacyUser(store);
    const anon = (await handleAuth(req('POST', '/api/auth/tour-done', {}), store, ctx())) as Response;
    expect(anon.status).toBe(401);
    const res = (await handleAuth(req('POST', '/api/auth/tour-done', {}, cookie), store, ctx())) as Response;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await me(store, cookie)).tourDone).toBe(true);
  });

  it('signin returns the account fields too', async () => {
    const store = new MemoryStore();
    await handleAuth(
      req('POST', '/api/auth/signup', { username: 'alice', password: 'password1', acceptTerms: true, birthYear: 2000 }),
      store,
      ctx(),
    );
    const res = (await handleAuth(
      req('POST', '/api/auth/signin', { username: 'alice', password: 'password1' }),
      store,
      ctx(),
    )) as Response;
    const body = (await res.json()) as { user: Record<string, unknown> };
    expect(body.user).toEqual({
      id: 1,
      username: 'alice',
      role: 'admin',
      tosVersion: TOS_VERSION,
      tourDone: false,
    });
  });
});
