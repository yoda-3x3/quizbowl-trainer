/**
 * Account sync for personal Learn data, and achievements.
 *
 * Routes (mounted from index.ts, all signed-in only):
 *   GET    /api/me/data/:kind        -> every item of that kind for the caller
 *   POST   /api/me/data/:kind        -> batch upsert { items: [{ key, value, updatedAt }] }
 *   PUT    /api/me/data/:kind/:key   -> upsert one item { value, updatedAt }
 *   DELETE /api/me/data/:kind/:key   -> remove one item
 *   GET    /api/me/achievements      -> the caller's earned achievements + the stats behind them
 *
 * Items are JSON documents keyed by (user, kind, key). Writes are
 * last-write-wins on the client's `updatedAt`: an upsert carrying an older
 * time than the stored row is skipped, so a stale device cannot clobber a
 * newer edit. Every kind is on an allowlist with its own caps (items, bytes
 * per item, bytes per kind). Rows are private: nothing here ever reads
 * another user's data, and none of it is shown to anyone else, so the chat
 * filter does not apply.
 *
 * Achievements are earned from server-side stats only, by the one rule in
 * achievements.ts, for every account alike. The `achievements` table just
 * remembers the first time each one was seen earned.
 */

import { requireUser, type AuthStore, type RequestContext } from './auth';
import { qualifies, type CategoryStatsRow } from './profile';
import {
  ACHIEVEMENTS,
  CATEGORY_PLAYED_MIN,
  DAY_MS,
  bestStreak,
  earnedAchievements,
  type AchievementStats,
  type EarnedAchievement,
} from './achievements';

// ---------------------------------------------------------------------------
// Kinds and caps
// ---------------------------------------------------------------------------

export interface KindLimits {
  /** Most items one user may hold of this kind. */
  maxItems: number;
  /** Most bytes (UTF-8 JSON) in one item's value. */
  maxValueBytes: number;
  /** Most bytes across every item of this kind. */
  maxTotalBytes: number;
}

export const KIND_LIMITS: Readonly<Record<string, KindLimits>> = {
  /** Answer Notes: one short note per answer. */
  notes: { maxItems: 2000, maxValueBytes: 4_096, maxTotalBytes: 1_000_000 },
  /** Question Folders: a folder holds slimmed tossups. */
  folders: { maxItems: 50, maxValueBytes: 250_000, maxTotalBytes: 2_000_000 },
  /** Flashcards: spaced-repetition state per card. */
  flashcards: { maxItems: 5000, maxValueBytes: 512, maxTotalBytes: 1_000_000 },
  /** Weekly Plan: per-category weekly goals. */
  plan: { maxItems: 8, maxValueBytes: 8_192, maxTotalBytes: 32_768 },
  /** Tournament Prep: target date + level. */
  prep: { maxItems: 8, maxValueBytes: 8_192, maxTotalBytes: 32_768 },
};

export const BATCH_MAX = 200;
export const BODY_MAX_BYTES = 2_500_000;
export const KEY_MAX = 160;
const MAX_DEPTH = 12;

export interface UserDataItem {
  key: string;
  /** Parsed JSON value. */
  value: unknown;
  updated_at: number;
}

export interface UserDataWrite {
  key: string;
  /** JSON text. */
  valueText: string;
  bytes: number;
  updatedAt: number;
}

export function isKind(kind: string): boolean {
  return Object.prototype.hasOwnProperty.call(KIND_LIMITS, kind);
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export function validKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && key.length <= KEY_MAX && !CONTROL.test(key);
}

function depthOk(v: unknown, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  if (Array.isArray(v)) return v.every((x) => depthOk(x, depth + 1));
  if (v && typeof v === 'object') return Object.values(v).every((x) => depthOk(x, depth + 1));
  return true;
}

const encoder = new TextEncoder();

export function byteLength(s: string): number {
  return encoder.encode(s).length;
}

/**
 * Validates one write against the kind's per-item cap. Returns the prepared
 * row, or an error string.
 */
export function prepareWrite(
  kind: string,
  raw: { key?: unknown; value?: unknown; updatedAt?: unknown },
  now: number,
): UserDataWrite | string {
  const limits = KIND_LIMITS[kind];
  if (!limits) return 'unknown kind';
  if (!validKey(raw.key)) return 'invalid key';
  if (raw.value === undefined) return 'value is required';
  if (typeof raw.value === 'number' && !Number.isFinite(raw.value)) return 'invalid value';
  if (!depthOk(raw.value, 0)) return 'value is nested too deeply';
  let valueText: string;
  try {
    valueText = JSON.stringify(raw.value);
  } catch {
    return 'value is not JSON';
  }
  if (typeof valueText !== 'string') return 'value is not JSON';
  const bytes = byteLength(valueText);
  if (bytes > limits.maxValueBytes) return `value too large (max ${limits.maxValueBytes} bytes)`;
  let updatedAt = now;
  if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0) {
    // A clock running ahead is pulled back to now, so one device cannot win
    // every future conflict.
    updatedAt = Math.min(Math.floor(raw.updatedAt), now);
  }
  return { key: raw.key, valueText, bytes, updatedAt };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface UserDataStore {
  list(userId: number, kind: string): Promise<UserDataItem[]>;
  /** Item count and total value bytes for (user, kind). */
  usage(userId: number, kind: string): Promise<{ items: number; bytes: number }>;
  /** Stored byte sizes of whichever of `keys` already exist. */
  sizesOf(userId: number, kind: string, keys: string[]): Promise<Map<string, number>>;
  /** Last-write-wins upsert. Returns how many rows were written. */
  upsert(userId: number, kind: string, writes: UserDataWrite[]): Promise<number>;
  remove(userId: number, kind: string, key: string): Promise<boolean>;
  achievementStats(userId: number): Promise<AchievementStats>;
  unlocked(userId: number): Promise<EarnedAchievement[]>;
  recordUnlocks(userId: number, ids: string[], now: number): Promise<void>;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function parseValue(text: unknown): unknown {
  try {
    return JSON.parse(String(text));
  } catch {
    return null;
  }
}

/** Aggregates the stats achievements read, from rows any account has. */
export function statsFrom(
  categoryRows: CategoryStatsRow[],
  activeDays: number[],
  ratedWins: number,
  quickPlayWins: number,
): AchievementStats {
  let heard = 0;
  let correct = 0;
  let powers = 0;
  let played = 0;
  let strong = 0;
  for (const r of categoryRows) {
    heard += r.heard;
    correct += r.correct;
    powers += r.powers;
    if (r.heard >= CATEGORY_PLAYED_MIN) played += 1;
    if (qualifies(r)) strong += 1;
  }
  return {
    heard,
    correct,
    powers,
    categoriesPlayed: played,
    categoriesStrong: strong,
    bestStreakDays: bestStreak(activeDays),
    ratedWins: Math.max(0, ratedWins),
    quickPlayWins: Math.max(0, quickPlayWins),
  };
}

export function d1UserDataStore(db: D1Database): UserDataStore {
  return {
    async list(userId, kind) {
      const res = await db
        .prepare(
          `SELECT key, value, updated_at FROM user_data
            WHERE user_id = ? AND kind = ? ORDER BY updated_at DESC, key`,
        )
        .bind(userId, kind)
        .all<Record<string, unknown>>();
      return (res.results ?? []).map((r) => ({
        key: String(r.key),
        value: parseValue(r.value),
        updated_at: num(r.updated_at),
      }));
    },

    async usage(userId, kind) {
      const row = await db
        .prepare(
          `SELECT COUNT(*) AS n, COALESCE(SUM(length(CAST(value AS BLOB))), 0) AS bytes
             FROM user_data WHERE user_id = ? AND kind = ?`,
        )
        .bind(userId, kind)
        .first<Record<string, unknown>>();
      return { items: num(row?.n), bytes: num(row?.bytes) };
    },

    async sizesOf(userId, kind, keys) {
      const out = new Map<string, number>();
      if (keys.length === 0) return out;
      const res = await db
        .prepare(
          `SELECT key, length(CAST(value AS BLOB)) AS bytes FROM user_data
            WHERE user_id = ?1 AND kind = ?2 AND key IN (SELECT value FROM json_each(?3))`,
        )
        .bind(userId, kind, JSON.stringify(keys))
        .all<Record<string, unknown>>();
      for (const r of res.results ?? []) out.set(String(r.key), num(r.bytes));
      return out;
    },

    async upsert(userId, kind, writes) {
      if (writes.length === 0) return 0;
      // One statement for the whole batch (json_each), so a sync costs one
      // D1 query however many items it carries.
      const payload = JSON.stringify(writes.map((w) => [w.key, w.valueText, w.updatedAt]));
      const res = await db
        .prepare(
          `INSERT INTO user_data (user_id, kind, key, value, updated_at)
           SELECT ?1, ?2, json_extract(value, '$[0]'), json_extract(value, '$[1]'),
                  json_extract(value, '$[2]')
             FROM json_each(?3) WHERE true
           ON CONFLICT (user_id, kind, key) DO UPDATE SET
             value = excluded.value, updated_at = excluded.updated_at
           WHERE excluded.updated_at >= user_data.updated_at`,
        )
        .bind(userId, kind, payload)
        .run();
      return num(res.meta?.changes);
    },

    async remove(userId, kind, key) {
      const res = await db
        .prepare('DELETE FROM user_data WHERE user_id = ? AND kind = ? AND key = ?')
        .bind(userId, kind, key)
        .run();
      return num(res.meta?.changes) > 0;
    },

    async achievementStats(userId) {
      const [cats, days, rating, qp] = await Promise.all([
        db
          .prepare(
            `SELECT user_id, category, heard, correct, tossups, powers, negs, buzz_sum, buzz_n, updated_at
               FROM user_category_stats WHERE user_id = ?`,
          )
          .bind(userId)
          .all<Record<string, unknown>>(),
        db
          .prepare(`SELECT DISTINCT at / ${DAY_MS} AS d FROM stat_attempts WHERE user_id = ?`)
          .bind(userId)
          .all<Record<string, unknown>>(),
        db
          .prepare('SELECT wins FROM player_ratings WHERE user_id = ?')
          .bind(userId)
          .first<Record<string, unknown>>(),
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM quickplay_matches
              WHERE state = 'finished' AND winner_user_id = ?`,
          )
          .bind(userId)
          .first<Record<string, unknown>>(),
      ]);
      const rows: CategoryStatsRow[] = (cats.results ?? []).map((r) => ({
        userId: num(r.user_id),
        category: String(r.category ?? ''),
        heard: num(r.heard),
        correct: num(r.correct),
        tossups: num(r.tossups),
        powers: num(r.powers),
        negs: num(r.negs),
        buzzSum: num(r.buzz_sum),
        buzzN: num(r.buzz_n),
        updatedAt: num(r.updated_at),
      }));
      return statsFrom(
        rows,
        (days.results ?? []).map((r) => Math.floor(num(r.d))),
        num(rating?.wins),
        num(qp?.n),
      );
    },

    async unlocked(userId) {
      const res = await db
        .prepare('SELECT achievement_id, unlocked_at FROM achievements WHERE user_id = ?')
        .bind(userId)
        .all<Record<string, unknown>>();
      return (res.results ?? []).map((r) => ({
        id: String(r.achievement_id),
        unlocked_at: num(r.unlocked_at),
      }));
    },

    async recordUnlocks(userId, ids, now) {
      if (ids.length === 0) return;
      await db
        .prepare(
          `INSERT OR IGNORE INTO achievements (user_id, achievement_id, unlocked_at)
           SELECT ?1, value, ?2 FROM json_each(?3)`,
        )
        .bind(userId, now, JSON.stringify(ids))
        .run();
    },
  };
}

// ---------------------------------------------------------------------------
// Achievements
// ---------------------------------------------------------------------------

/**
 * Earned achievements for any account, in catalogue order, recording first
 * unlock times for newly earned ones. Once earned, an achievement stays
 * earned. The same code runs for every account.
 */
export async function resolveAchievements(
  store: UserDataStore,
  userId: number,
  now: number,
): Promise<{ achievements: EarnedAchievement[]; stats: AchievementStats }> {
  const [stats, recorded] = await Promise.all([store.achievementStats(userId), store.unlocked(userId)]);
  const at = new Map(recorded.map((r) => [r.id, r.unlocked_at]));
  const fresh = earnedAchievements(stats).filter((id) => !at.has(id));
  if (fresh.length > 0) {
    await store.recordUnlocks(userId, fresh, now);
    for (const id of fresh) at.set(id, now);
  }
  const achievements = ACHIEVEMENTS.filter((a) => at.has(a.id)).map((a) => ({
    id: a.id,
    unlocked_at: at.get(a.id) ?? now,
  }));
  return { achievements, stats };
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const text = await request.text();
    if (byteLength(text) > BODY_MAX_BYTES) return null;
    const body = JSON.parse(text) as unknown;
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Applies the per-kind item and total caps to a batch, then writes it.
 * Returns a response-ready result.
 */
async function writeBatch(
  store: UserDataStore,
  userId: number,
  kind: string,
  writes: UserDataWrite[],
): Promise<{ status: number; body: Record<string, unknown> }> {
  const limits = KIND_LIMITS[kind]!;
  // Last write in the batch wins for a repeated key.
  const byKey = new Map<string, UserDataWrite>();
  for (const w of writes) {
    const prev = byKey.get(w.key);
    if (!prev || w.updatedAt >= prev.updatedAt) byKey.set(w.key, w);
  }
  const unique = [...byKey.values()];
  const [usage, existing] = await Promise.all([
    store.usage(userId, kind),
    store.sizesOf(userId, kind, unique.map((w) => w.key)),
  ]);
  let items = usage.items;
  let bytes = usage.bytes;
  for (const w of unique) {
    const old = existing.get(w.key);
    if (old === undefined) items += 1;
    bytes += w.bytes - (old ?? 0);
  }
  if (items > limits.maxItems) {
    return { status: 413, body: { error: `too many ${kind} (max ${limits.maxItems})` } };
  }
  if (bytes > limits.maxTotalBytes) {
    return { status: 413, body: { error: `${kind} storage is full` } };
  }
  const stored = await store.upsert(userId, kind, unique);
  return { status: 200, body: { stored, skipped: unique.length - stored } };
}

export interface UserDataDeps {
  auth: AuthStore;
  store: UserDataStore;
  ctx: RequestContext;
}

/**
 * Handles /api/me/data/* and /api/me/achievements. Returns null for any
 * other path so the caller falls through.
 */
export async function handleUserData(request: Request, deps: UserDataDeps): Promise<Response | null> {
  const path = new URL(request.url).pathname;

  if (path === '/api/me/achievements') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const me = await requireUser(request, deps.auth, deps.ctx.now);
    if (!me) return json({ error: 'not signed in' }, 401);
    return json(await resolveAchievements(deps.store, me.id, deps.ctx.now));
  }

  const m = /^\/api\/me\/data\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if (!m) return null;

  const me = await requireUser(request, deps.auth, deps.ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);

  const kind = m[1] ?? '';
  if (!isKind(kind)) return json({ error: 'unknown kind' }, 404);
  const limits = KIND_LIMITS[kind]!;

  let key: string | null = null;
  if (m[2] !== undefined) {
    try {
      key = decodeURIComponent(m[2]);
    } catch {
      return json({ error: 'invalid key' }, 400);
    }
    if (!validKey(key)) return json({ error: 'invalid key' }, 400);
  }

  if (key === null) {
    if (request.method === 'GET') {
      const items = await deps.store.list(me.id, kind);
      return json({ kind, items, limits });
    }
    if (request.method === 'POST') {
      const body = await readBody(request);
      if (!body || !Array.isArray(body.items)) return json({ error: 'items must be an array' }, 400);
      if (body.items.length > BATCH_MAX) return json({ error: `at most ${BATCH_MAX} items per request` }, 400);
      const writes: UserDataWrite[] = [];
      for (const raw of body.items) {
        const w = prepareWrite(kind, (raw ?? {}) as Record<string, unknown>, deps.ctx.now);
        if (typeof w === 'string') return json({ error: w }, 400);
        writes.push(w);
      }
      const r = await writeBatch(deps.store, me.id, kind, writes);
      return json(r.body, r.status);
    }
    return json({ error: 'method not allowed' }, 405);
  }

  if (request.method === 'PUT') {
    const body = await readBody(request);
    if (!body) return json({ error: 'invalid JSON body' }, 400);
    const w = prepareWrite(kind, { key, value: body.value, updatedAt: body.updatedAt }, deps.ctx.now);
    if (typeof w === 'string') return json({ error: w }, w.startsWith('value too large') ? 413 : 400);
    const r = await writeBatch(deps.store, me.id, kind, [w]);
    if (r.status !== 200) return json(r.body, r.status);
    return json({ stored: Number(r.body.stored) > 0, updated_at: w.updatedAt, limits });
  }

  if (request.method === 'DELETE') {
    const deleted = await deps.store.remove(me.id, kind, key);
    return json({ deleted });
  }

  return json({ error: 'method not allowed' }, 405);
}
