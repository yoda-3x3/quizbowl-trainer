import { beforeEach, describe, expect, it } from 'vitest';
import {
  __accountForTests,
  __resetUserData,
  clearLocalUserData,
  getAll,
  getItem,
  mergeLww,
  removeItem,
  setItem,
  subscribe,
  syncUserData,
} from '../userData';

/** A tiny in-memory /api/me/data server with last-write-wins. */
function fakeServer() {
  const rows = new Map<string, Map<string, { value: unknown; updated_at: number }>>();
  const calls: Array<{ method: string; path: string }> = [];
  const kindRows = (kind: string) => {
    if (!rows.has(kind)) rows.set(kind, new Map());
    return rows.get(kind)!;
  };
  const put = (kind: string, key: string, value: unknown, at: number) => {
    const cur = kindRows(kind).get(key);
    if (!cur || at >= cur.updated_at) kindRows(kind).set(key, { value, updated_at: at });
  };
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input);
    const method = init.method ?? 'GET';
    calls.push({ method, path });
    const m = /^\/api\/me\/data\/([^/]+)(?:\/(.+))?$/.exec(path)!;
    const kind = m[1]!;
    const key = m[2] ? decodeURIComponent(m[2]) : null;
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (method === 'GET') {
      const items = [...kindRows(kind)].map(([k, v]) => ({ key: k, ...v }));
      return new Response(JSON.stringify({ items }), { status: 200 });
    }
    if (method === 'POST') {
      for (const it of body.items) put(kind, it.key, it.value, it.updatedAt);
      return new Response('{}', { status: 200 });
    }
    if (method === 'PUT') {
      put(kind, key!, body.value, body.updatedAt);
      return new Response('{}', { status: 200 });
    }
    if (method === 'DELETE') {
      kindRows(kind).delete(key!);
      return new Response('{}', { status: 200 });
    }
    return new Response('{}', { status: 405 });
  }) as typeof fetch;
  return { rows, calls, put, fetchImpl };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('mergeLww', () => {
  it('keeps the newer side and lists local-only or newer keys for upload', () => {
    const { merged, upload, remove } = mergeLww(
      { a: { value: 'mine', updatedAt: 10 }, b: { value: 'old', updatedAt: 1 }, c: { value: 'only', updatedAt: 5 } },
      [
        { key: 'a', value: 'theirs', updated_at: 5 },
        { key: 'b', value: 'new', updated_at: 9 },
        { key: 'd', value: 'server', updated_at: 3 },
      ],
    );
    expect(merged).toEqual({
      a: { value: 'mine', updatedAt: 10 },
      b: { value: 'new', updatedAt: 9 },
      c: { value: 'only', updatedAt: 5 },
      d: { value: 'server', updatedAt: 3 },
    });
    expect(upload.sort()).toEqual(['a', 'c']);
    expect(remove).toEqual([]);
  });

  it('a tombstone removes a server copy that is not newer than the delete', () => {
    const r = mergeLww({}, [
      { key: 'gone', value: 1, updated_at: 5 },
      { key: 'edited-later', value: 2, updated_at: 50 },
    ], { gone: 10, 'edited-later': 10 });
    expect(r.remove).toEqual(['gone']);
    expect(Object.keys(r.merged)).toEqual(['edited-later']);
  });
});

describe('userData store', () => {
  let server: ReturnType<typeof fakeServer>;
  beforeEach(() => {
    server = fakeServer();
    __resetUserData({ fetch: server.fetchImpl });
  });

  it('works for a guest without touching the network', () => {
    setItem('notes', 'emily dickinson', { text: 'dashes' }, 100);
    expect(getItem('notes', 'emily dickinson')).toEqual({ text: 'dashes' });
    expect(getAll('notes')).toEqual({ 'emily dickinson': { text: 'dashes' } });
    removeItem('notes', 'emily dickinson');
    expect(getAll('notes')).toEqual({});
    expect(server.calls).toEqual([]);
  });

  it('notifies subscribers', () => {
    const seen: number[] = [];
    const off = subscribe('plan', (m) => seen.push(Object.keys(m).length));
    setItem('plan', 'week', { goals: {} });
    off();
    setItem('plan', 'other', {});
    expect(seen).toEqual([1]);
  });

  it('uploads guest data on sign-in and merges the account copy', async () => {
    setItem('notes', 'guest note', 'from guest', 100);
    server.put('notes', 'server note', 'from account', 50);
    await syncUserData(7);
    expect(__accountForTests()).toBe(7);
    expect(getAll('notes')).toEqual({ 'guest note': 'from guest', 'server note': 'from account' });
    expect(server.rows.get('notes')?.get('guest note')?.value).toBe('from guest');
  });

  it('mirrors writes and deletes once signed in', async () => {
    await syncUserData(7);
    setItem('folders', 'f1', { name: 'Opera' }, 200);
    await flush();
    expect(server.rows.get('folders')?.get('f1')?.value).toEqual({ name: 'Opera' });
    removeItem('folders', 'f1');
    await flush();
    expect(server.rows.get('folders')?.has('f1')).toBe(false);
  });

  it("discards another account's leftovers before syncing", async () => {
    const seven = fakeServer();
    const eight = fakeServer();
    let active = seven.fetchImpl;
    __resetUserData({ fetch: ((...args: Parameters<typeof fetch>) => active(...args)) as typeof fetch });
    await syncUserData(7);
    setItem('notes', 'private', 'seven', 100);
    await flush();
    active = eight.fetchImpl;
    await syncUserData(8);
    expect(getAll('notes')).toEqual({});
    expect(eight.rows.get('notes')?.size ?? 0).toBe(0);
  });

  it('clears the local copy on sign-out', async () => {
    await syncUserData(7);
    setItem('notes', 'k', 'v', 100);
    clearLocalUserData();
    expect(getAll('notes')).toEqual({});
    expect(__accountForTests()).toBeNull();
  });

  it('keeps local data when the server is unreachable', async () => {
    setItem('notes', 'k', 'v', 100);
    __resetUserData({ fetch: (async () => { throw new Error('offline'); }) as typeof fetch });
    setItem('notes', 'k', 'v', 100);
    await expect(syncUserData(7)).rejects.toThrow();
    expect(getItem('notes', 'k')).toBe('v');
  });
});
