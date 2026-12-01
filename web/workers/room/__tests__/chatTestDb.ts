/**
 * Test harness for the chat suites (not a test file itself): a D1Database
 * shim over node:sqlite with every migration applied, so chatStore.ts's SQL
 * runs for real, plus recording fakes for the hub and the Room DO bridge.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncT } from 'node:sqlite';
import { d1Store } from '../auth';
import type { ChatDeps, RoomChatDeleter } from '../chatApi';
import { d1ChatStore } from '../chatStore';
import type { HubPublish, HubPublisher } from '../chatTypes';
import { TOS_VERSION } from '../terms';

// Loaded at runtime: Vite strips the node: prefix from a static import of
// node:sqlite, which only exists under that prefix.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
type DatabaseSync = DatabaseSyncT;

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

type Param = string | number | null;

function toParam(v: unknown): Param {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  return String(v);
}

class ShimStatement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    readonly params: Param[] = [],
  ) {}
  bind(...args: unknown[]): ShimStatement {
    return new ShimStatement(this.db, this.sql, args.map(toParam));
  }
  async first<T>(col?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (col ? row[col] : row) as T;
  }
  async all<T>(): Promise<{ results: T[]; success: true; meta: Record<string, unknown> }> {
    const rows = this.db.prepare(this.sql).all(...this.params) as T[];
    return { results: rows, success: true, meta: {} };
  }
  async run(): Promise<{ results: []; success: true; meta: { changes: number; last_row_id: number } }> {
    return this.runSync();
  }
  runSync() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return {
      results: [] as [],
      success: true as const,
      meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
    };
  }
}

export interface TestDb {
  db: D1Database;
  raw: DatabaseSync;
}

export function makeTestDb(): TestDb {
  const raw = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    raw.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  }
  const shim = {
    prepare: (sql: string) => new ShimStatement(raw, sql),
    async batch(stmts: ShimStatement[]) {
      raw.exec('BEGIN');
      try {
        // Reads return their rows, like D1's batch; writes return run meta.
        const out = stmts.map((s) =>
          /^\s*(SELECT|WITH)\b/i.test(s.sql)
            ? { results: raw.prepare(s.sql).all(...s.params), success: true as const, meta: {} }
            : s.runSync(),
        );
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
  return { db: shim as unknown as D1Database, raw };
}

export const DAY = 24 * 60 * 60 * 1000;
export const T0 = 1_900_000_000_000;

export function addUser(
  t: TestDb,
  username: string,
  opts: {
    role?: string;
    createdAt?: number;
    dmPolicy?: 'everyone' | 'nobody';
    /** Defaults to the current TOS_VERSION (accepted); null = never accepted. */
    tosVersion?: string | null;
    teamId?: number | null;
  } = {},
): { id: number; cookie: string } {
  const r = t.raw
    .prepare(
      `INSERT INTO users (username, pw_hash, role, created_at, dm_policy, tos_version, team_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      username,
      '!',
      opts.role ?? 'user',
      opts.createdAt ?? T0 - 30 * DAY,
      opts.dmPolicy ?? 'everyone',
      opts.tosVersion === undefined ? TOS_VERSION : opts.tosVersion,
      opts.teamId ?? null,
    );
  const id = Number(r.lastInsertRowid);
  const token = `tok_${username}_${id}`;
  t.raw
    .prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, id, T0 - DAY, T0 + 365 * DAY);
  return { id, cookie: `session=${token}` };
}

/** An approved (or other status) team row; returns its id. */
export function addTeam(t: TestDb, name: string, status = 'approved'): number {
  const r = t.raw
    .prepare('INSERT INTO teams (name, status, created_at) VALUES (?, ?, ?)')
    .run(name, status, T0 - DAY);
  return Number(r.lastInsertRowid);
}

/** Puts a user (or bot) on a team (users.team_id). */
export function setTeam(t: TestDb, userId: number, teamId: number | null): void {
  t.raw.prepare('UPDATE users SET team_id = ? WHERE id = ?').run(teamId, userId);
}

/** Makes two users accepted friends directly. */
export function befriend(t: TestDb, a: number, b: number): void {
  const [x, y] = a < b ? [a, b] : [b, a];
  t.raw
    .prepare(
      `INSERT INTO friendships (user_a, user_b, status, requested_by, suppressed, created_at, accepted_at)
       VALUES (?, ?, 'accepted', ?, 0, ?, ?)`,
    )
    .run(x, y, a, T0 - DAY, T0 - DAY);
}

/** Any one bot account seeded by migration 0011. */
export function someBot(t: TestDb, offset = 0): { id: number; username: string } {
  const r = t.raw
    .prepare("SELECT id, username FROM users WHERE role = 'bot' ORDER BY id LIMIT 1 OFFSET ?")
    .get(offset) as { id: number; username: string };
  return { id: Number(r.id), username: String(r.username) };
}

export class FakeHub implements HubPublisher {
  published: HubPublish[] = [];
  onlineIds = new Set<number>();
  async publish(p: HubPublish): Promise<void> {
    this.published.push(p);
  }
  async online(ids: number[]): Promise<number[]> {
    return ids.filter((id) => this.onlineIds.has(id));
  }
  clear(): void {
    this.published = [];
  }
}

export class FakeRooms implements RoomChatDeleter {
  deleted: Array<{ code: string; messageId: number }> = [];
  async deleteMessage(code: string, messageId: number): Promise<void> {
    this.deleted.push({ code, messageId });
  }
}

export interface Harness extends TestDb {
  hub: FakeHub;
  rooms: FakeRooms;
  now: number;
  deps(): ChatDeps;
}

export function makeHarness(): Harness {
  const t = makeTestDb();
  const h: Harness = {
    ...t,
    hub: new FakeHub(),
    rooms: new FakeRooms(),
    now: T0,
    deps() {
      return {
        auth: d1Store(t.db),
        store: d1ChatStore(t.db),
        hub: h.hub,
        rooms: h.rooms,
        ctx: { ip: '127.0.0.1', colo: 'local', now: h.now },
      };
    },
  };
  return h;
}

export function req(path: string, cookie: string | null, init: { method?: string; body?: unknown } = {}): Request {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`https://x.test${path}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}
