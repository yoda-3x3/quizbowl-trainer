/**
 * Personal Learn data (answer notes, question folders, flashcard schedule,
 * weekly plan, tournament prep), kept on the device and synced to the account.
 *
 * - Guests keep everything in localStorage. Every access is wrapped: storage
 *   throws in private mode and when site data is blocked, and then this falls
 *   back to memory for the session.
 * - Signed in, every write still lands locally first and is then sent to
 *   `/api/me/data/:kind` (workers/room/userData.ts). A failed send is simply
 *   retried by the next sync, because the local copy is newer than the server's.
 * - On sign-in (`syncUserData`) guest data is uploaded to the account, then
 *   local and server copies are merged last-write-wins on `updatedAt`.
 *   Deletions are remembered as tombstones until the server has them.
 * - On sign-out the local copy is cleared: it lives in the account now, and
 *   the next person on this device should not see it.
 */

import { useEffect, useRef, useState } from 'react';

export type DataKind = 'notes' | 'folders' | 'flashcards' | 'plan' | 'prep';

export const DATA_KINDS: readonly DataKind[] = ['notes', 'folders', 'flashcards', 'plan', 'prep'];

export interface Entry<T = unknown> {
  value: T;
  updatedAt: number;
}

export type KindMap = Record<string, Entry>;

export interface RemoteItem {
  key: string;
  value: unknown;
  updated_at: number;
}

const DATA_KEY = (kind: DataKind) => `qbt.data.v1.${kind}`;
const TOMB_KEY = (kind: DataKind) => `qbt.data.v1.${kind}.deleted`;
const OWNER_KEY = 'qbt.data.v1.owner';

// ---------------------------------------------------------------------------
// Pure merge
// ---------------------------------------------------------------------------

/**
 * Last-write-wins merge of the local copy with the server's list. Returns the
 * merged map, the keys whose local copy is newer (to upload) and the
 * tombstoned keys the server still has (to delete there). A tombstone beats
 * a server copy that is not newer than the deletion.
 */
export function mergeLww(
  local: KindMap,
  remote: RemoteItem[],
  tombstones: Record<string, number> = {},
): { merged: KindMap; upload: string[]; remove: string[] } {
  const merged: KindMap = {};
  const upload: string[] = [];
  const remove: string[] = [];
  const seen = new Set<string>();
  for (const r of remote) {
    seen.add(r.key);
    const mine = local[r.key];
    const deletedAt = tombstones[r.key];
    if (deletedAt !== undefined && deletedAt >= r.updated_at && !mine) {
      remove.push(r.key);
      continue;
    }
    if (mine && mine.updatedAt > r.updated_at) {
      merged[r.key] = mine;
      upload.push(r.key);
    } else {
      merged[r.key] = { value: r.value, updatedAt: r.updated_at };
    }
  }
  for (const [key, entry] of Object.entries(local)) {
    if (seen.has(key)) continue;
    merged[key] = entry;
    upload.push(key);
  }
  return { merged, upload, remove };
}

// ---------------------------------------------------------------------------
// Local storage, guarded
// ---------------------------------------------------------------------------

const memory = new Map<string, string>();

function readRaw(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
  } catch {
    // Blocked storage: fall through to memory.
  }
  return memory.get(key) ?? null;
}

function writeRaw(key: string, value: string | null): void {
  if (value === null) memory.delete(key);
  else memory.set(key, value);
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Quota or blocked storage: the memory copy carries the session.
  }
}

function readJson<T>(key: string, fallback: T): T {
  const text = readRaw(key);
  if (!text) return fallback;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function isEntry(v: unknown): v is Entry {
  return (
    !!v &&
    typeof v === 'object' &&
    'value' in v &&
    typeof (v as Entry).updatedAt === 'number' &&
    Number.isFinite((v as Entry).updatedAt)
  );
}

const cache = new Map<DataKind, KindMap>();

function load(kind: DataKind): KindMap {
  const hit = cache.get(kind);
  if (hit) return hit;
  const raw = readJson<Record<string, unknown>>(DATA_KEY(kind), {});
  const map: KindMap = {};
  for (const [k, v] of Object.entries(raw)) if (isEntry(v)) map[k] = v;
  cache.set(kind, map);
  return map;
}

function save(kind: DataKind, map: KindMap): void {
  cache.set(kind, map);
  writeRaw(DATA_KEY(kind), Object.keys(map).length ? JSON.stringify(map) : null);
  for (const l of listeners.get(kind) ?? []) l(map);
}

function tombstones(kind: DataKind): Record<string, number> {
  return readJson<Record<string, number>>(TOMB_KEY(kind), {});
}

function saveTombstones(kind: DataKind, t: Record<string, number>): void {
  writeRaw(TOMB_KEY(kind), Object.keys(t).length ? JSON.stringify(t) : null);
}

// ---------------------------------------------------------------------------
// Public store API
// ---------------------------------------------------------------------------

const listeners = new Map<DataKind, Set<(m: KindMap) => void>>();

/** The signed-in account writes are mirrored to, or null for a guest. */
let account: number | null = null;
let fetchImpl: typeof fetch = (...args) => fetch(...args);

/** Every value of a kind, keyed. */
export function getAll<T>(kind: DataKind): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, e] of Object.entries(load(kind))) out[k] = e.value as T;
  return out;
}

export function getItem<T>(kind: DataKind, key: string): T | undefined {
  return load(kind)[key]?.value as T | undefined;
}

function send(path: string, init: RequestInit): void {
  void fetchImpl(path, { credentials: 'same-origin', ...init }).catch(() => {
    // Offline: the next sync re-sends whatever is newer locally.
  });
}

/** Saves one item locally and, when signed in, to the account. */
export function setItem<T>(kind: DataKind, key: string, value: T, now = Date.now()): void {
  const map = { ...load(kind), [key]: { value, updatedAt: now } };
  save(kind, map);
  const t = tombstones(kind);
  if (key in t) {
    delete t[key];
    saveTombstones(kind, t);
  }
  if (account !== null) {
    send(`/api/me/data/${kind}/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value, updatedAt: now }),
    });
  }
}

/** Removes one item locally and, when signed in, from the account. */
export function removeItem(kind: DataKind, key: string, now = Date.now()): void {
  const map = { ...load(kind) };
  if (!(key in map)) return;
  delete map[key];
  save(kind, map);
  if (account !== null) {
    // Remember the deletion until a sync confirms the server dropped it.
    saveTombstones(kind, { ...tombstones(kind), [key]: now });
    void fetchImpl(`/api/me/data/${kind}/${encodeURIComponent(key)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    })
      .then((res) => {
        if (!res.ok) return;
        const t = tombstones(kind);
        delete t[key];
        saveTombstones(kind, t);
      })
      .catch(() => {
        // Offline: the tombstone is retried on the next sync.
      });
  }
}

export function subscribe(kind: DataKind, fn: (m: KindMap) => void): () => void {
  const set = listeners.get(kind) ?? new Set();
  set.add(fn);
  listeners.set(kind, set);
  return () => set.delete(fn);
}

/** Live values of one kind, re-rendering on every change (local or synced). */
export function useUserData<T>(kind: DataKind): Record<string, T> {
  const [map, setMap] = useState<Record<string, T>>(() => getAll<T>(kind));
  useEffect(() => {
    setMap(getAll<T>(kind));
    return subscribe(kind, () => setMap(getAll<T>(kind)));
  }, [kind]);
  return map;
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

const UPLOAD_CHUNK_ITEMS = 100;
const UPLOAD_CHUNK_BYTES = 900_000;

async function upload(kind: DataKind, map: KindMap, keys: string[]): Promise<void> {
  let batch: Array<{ key: string; value: unknown; updatedAt: number }> = [];
  let bytes = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    const res = await fetchImpl(`/api/me/data/${kind}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: batch }),
    });
    if (!res.ok && res.status !== 413) throw new Error(`upload failed (${res.status})`);
    batch = [];
    bytes = 0;
  };
  for (const key of keys) {
    const e = map[key];
    if (!e) continue;
    const size = JSON.stringify(e.value).length;
    if (batch.length >= UPLOAD_CHUNK_ITEMS || (batch.length > 0 && bytes + size > UPLOAD_CHUNK_BYTES)) {
      await flush();
    }
    batch.push({ key, value: e.value, updatedAt: e.updatedAt });
    bytes += size;
  }
  await flush();
}

/**
 * Brings this device and the account together after sign-in. Guest data (and
 * this account's own earlier data) is uploaded; another account's leftover
 * data on this device is discarded first. Throws on a network failure, leaving
 * the local copy untouched.
 */
export async function syncUserData(userId: number): Promise<void> {
  const owner = readRaw(OWNER_KEY);
  const foreign = owner !== null && owner !== '' && owner !== String(userId);
  account = userId;
  for (const kind of DATA_KINDS) {
    if (foreign) {
      save(kind, {});
      saveTombstones(kind, {});
    }
    const res = await fetchImpl(`/api/me/data/${kind}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`sync failed (${res.status})`);
    const body = (await res.json()) as { items?: RemoteItem[] };
    const remote = Array.isArray(body.items) ? body.items : [];
    const tomb = tombstones(kind);
    const { merged, upload: up, remove } = mergeLww(load(kind), remote, tomb);
    save(kind, merged);
    await upload(kind, merged, up);
    for (const key of remove) {
      const del = await fetchImpl(`/api/me/data/${kind}/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!del.ok) throw new Error(`sync failed (${del.status})`);
    }
    saveTombstones(kind, {});
  }
  writeRaw(OWNER_KEY, String(userId));
}

/** Drops this device's copy after sign-out; the account keeps it. */
export function clearLocalUserData(): void {
  account = null;
  for (const kind of DATA_KINDS) {
    save(kind, {});
    saveTombstones(kind, {});
  }
  writeRaw(OWNER_KEY, '');
}

/**
 * Keeps the store pointed at the signed-in account: syncs on sign-in, clears
 * the local copy on sign-out. `loading` holds off until auth has answered.
 */
export function useUserDataSync(userId: number | null | undefined, loading: boolean): void {
  const last = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (loading) return;
    const id = userId ?? null;
    if (last.current === id) return;
    const prev = last.current;
    last.current = id;
    if (id !== null) {
      void syncUserData(id).catch(() => {
        // Offline at sign-in: writes still mirror; the next sign-in merges.
      });
      return;
    }
    // Signed out now. Clear if this device holds an account's copy (a sign-out
    // just happened, or a session expired while away).
    const owner = readRaw(OWNER_KEY);
    if (prev !== undefined || (owner !== null && owner !== '')) clearLocalUserData();
    account = null;
  }, [userId, loading]);
}

/** Test seam. */
export function __resetUserData(opts: { fetch?: typeof fetch } = {}): void {
  cache.clear();
  memory.clear();
  listeners.clear();
  account = null;
  fetchImpl = opts.fetch ?? ((...args) => fetch(...args));
  try {
    if (typeof localStorage !== 'undefined') {
      for (const kind of DATA_KINDS) {
        localStorage.removeItem(DATA_KEY(kind));
        localStorage.removeItem(TOMB_KEY(kind));
      }
      localStorage.removeItem(OWNER_KEY);
    }
  } catch {
    // Nothing to clear.
  }
}

/** Test seam: who writes are mirrored to. */
export function __accountForTests(): number | null {
  return account;
}
