import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CACHE_TTL_MS,
  MAX_PAGE_SIZE,
  ResearchError,
  buildFrequencyUrl,
  buildQueryUrl,
  buildRandomUrl,
  configureQbSearch,
  frequencyList,
  friendlyMessage,
  latest,
  parseFrequencyResponse,
  parseQueryResponse,
  randomTossups,
  requestsSent,
  resetQbSearch,
  searchTossups,
  sequential,
} from '../qbsearch';
import { fakeFetch, memoryStorage, raw } from './fixtures';

let clock = 1_000_000;
const sleeps: number[] = [];

function setup(routes: Parameters<typeof fakeFetch>[0], storage = memoryStorage()) {
  const f = fakeFetch(routes);
  configureQbSearch({
    fetch: f.fn,
    storage,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { ...f, storage };
}

beforeEach(() => {
  clock = 1_000_000;
  sleeps.length = 0;
});
afterEach(() => resetQbSearch());

describe('URLs', () => {
  it('builds a stable /api/query URL with clamped page size and page', () => {
    const a = buildQueryUrl({ q: ' Hamlet ', searchType: 'answer', exactPhrase: true, difficulties: [5, 3], max: 999, page: 99 });
    const b = buildQueryUrl({ q: 'Hamlet', searchType: 'answer', exactPhrase: true, difficulties: [3, 5], max: 999, page: 99 });
    expect(a).toBe(b);
    const u = new URL(a);
    expect(u.origin + u.pathname).toBe('https://www.qbreader.org/api/query');
    expect(u.searchParams.get('q')).toBe('Hamlet');
    expect(u.searchParams.get('questionType')).toBe('tossup');
    expect(u.searchParams.get('maxReturnLength')).toBe(String(MAX_PAGE_SIZE));
    expect(u.searchParams.get('tossupPagination')).toBe('4');
    expect(u.searchParams.get('difficulties')).toBe('3,5');
  });

  it('builds frequency-list and random-tossup URLs', () => {
    const f = new URL(buildFrequencyUrl({ category: 'Literature', limit: 500 }));
    expect(f.pathname).toBe('/api/frequency-list');
    expect(f.searchParams.get('limit')).toBe('100');
    const r = new URL(buildRandomUrl({ categories: ['Science'], number: 200, minYear: 2015, standardOnly: true }));
    expect(r.pathname).toBe('/api/random-tossup');
    expect(r.searchParams.get('number')).toBe(String(MAX_PAGE_SIZE));
    expect(r.searchParams.get('categories')).toBe('Science');
    expect(r.searchParams.get('minYear')).toBe('2015');
  });
});

describe('parsing recorded responses', () => {
  it('parses /api/query', () => {
    const r = parseQueryResponse(raw.hamlet);
    expect(r.count).toBe(66);
    expect(r.tossups).toHaveLength(6);
    expect(r.tossups[0]!.questionSanitized).toContain('(*)');
    expect(parseQueryResponse(null)).toEqual({ count: 0, tossups: [] });
  });

  it('parses /api/frequency-list, count or frequency', () => {
    const rows = parseFrequencyResponse(raw.freqLit);
    expect(rows[0]).toEqual({ answer: 'Pablo Neruda', count: 96 });
    expect(parseFrequencyResponse({ frequencyList: [{ answer: 'X', frequency: 3 }] })).toEqual([{ answer: 'X', count: 3 }]);
    expect(parseFrequencyResponse({})).toEqual([]);
  });
});

describe('searchTossups', () => {
  it('caches in memory and session storage', async () => {
    const { calls, storage } = setup({ '/api/query': { body: raw.hamlet } });
    const p = { q: 'Hamlet', searchType: 'answer' as const, exactPhrase: true };
    const first = await searchTossups(p);
    const second = await searchTossups(p);
    expect(second).toEqual(first);
    expect(calls).toHaveLength(1);

    // A fresh session (memory cleared) is served from sessionStorage.
    const offline = fakeFetch({ '/api/query': { throws: true } });
    configureQbSearch({ fetch: offline.fn, storage, now: () => clock, sleep: async () => {} });
    expect((await searchTossups(p)).count).toBe(66);
    expect(offline.calls).toHaveLength(0);
  });

  it('expires cached results after the TTL', async () => {
    const { calls } = setup({ '/api/query': { body: raw.hamlet } });
    await searchTossups({ q: 'Hamlet' });
    clock += CACHE_TTL_MS + 1;
    await searchTossups({ q: 'Hamlet' });
    expect(calls).toHaveLength(2);
  });

  it('never caches randomized queries and skips empty ones', async () => {
    const { calls } = setup({ '/api/query': { body: raw.hamlet } });
    await searchTossups({ q: 'x', randomize: true });
    await searchTossups({ q: 'x', randomize: true });
    expect(await searchTossups({ q: '   ' })).toEqual({ count: 0, tossups: [] });
    expect(calls).toHaveLength(2);
    expect(requestsSent()).toBe(2);
  });

  it('survives a full session storage', async () => {
    const storage = memoryStorage(10);
    const { calls } = setup({ '/api/query': { body: raw.hamlet } }, storage);
    await searchTossups({ q: 'Hamlet' });
    await searchTossups({ q: 'Hamlet' });
    expect(calls).toHaveLength(1);
    expect(storage.map.size).toBe(0);
  });

  it('spaces requests apart', async () => {
    setup({ '/api/query': { body: raw.hamlet } });
    await searchTossups({ q: 'a' });
    await searchTossups({ q: 'b' });
    await searchTossups({ q: 'c' });
    expect(sleeps.length).toBe(2);
    expect(sleeps[1]!).toBeGreaterThan(sleeps[0]!);
  });

  it('turns failures into friendly errors', async () => {
    setup({ 'q=rate': { status: 429 }, 'q=down': { status: 503 }, 'q=net': { throws: true } });
    await expect(searchTossups({ q: 'rate' })).rejects.toMatchObject({ kind: 'rate-limit' });
    await expect(searchTossups({ q: 'down' })).rejects.toMatchObject({ kind: 'server', status: 503 });
    const err = await searchTossups({ q: 'net' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResearchError);
    expect(friendlyMessage(err)).toMatch(/Couldn't reach QB Reader/);
    expect(friendlyMessage(new Error('x'))).toMatch(/Try again/);
  });

  it('rejects with AbortError when aborted', async () => {
    setup({ '/api/query': { body: raw.hamlet } });
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(searchTossups({ q: 'Hamlet' }, { signal: ctrl.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('other endpoints', () => {
  it('caches frequency lists but not random draws', async () => {
    const { calls } = setup({ '/api/frequency-list': { body: raw.freqLit }, '/api/random-tossup': { body: raw.randomLit } });
    expect((await frequencyList({ category: 'Literature' }))[0]!.answer).toBe('Pablo Neruda');
    await frequencyList({ category: 'Literature' });
    expect(await frequencyList({})).toEqual([]);
    expect((await randomTossups({ number: 4 })).length).toBe(4);
    await randomTossups({ number: 4 });
    expect(calls.filter((c) => c.includes('frequency-list'))).toHaveLength(1);
    expect(calls.filter((c) => c.includes('random-tossup'))).toHaveLength(2);
  });
});

describe('latest()', () => {
  it('debounces bursts and only resolves the last call', async () => {
    vi.useFakeTimers();
    try {
      const seen: string[] = [];
      const runner = latest(async (q: string) => {
        seen.push(q);
        return q.toUpperCase();
      }, 300);
      const a = runner.run('a');
      const b = runner.run('ab');
      const c = runner.run('abc');
      await vi.advanceTimersByTimeAsync(300);
      expect(await a).toBeUndefined();
      expect(await b).toBeUndefined();
      expect(await c).toBe('ABC');
      expect(seen).toEqual(['abc']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts the request in flight when a new one starts', async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const runner = latest(
        (q: string, signal) =>
          new Promise<string>((resolve) => {
            signals.push(signal);
            setTimeout(() => resolve(q), 1000);
          }),
        0,
      );
      const first = runner.run('one');
      await vi.advanceTimersByTimeAsync(1);
      const second = runner.run('two');
      await vi.advanceTimersByTimeAsync(2000);
      expect(signals[0]!.aborted).toBe(true);
      expect(await first).toBeUndefined();
      expect(await second).toBe('two');
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes errors through', async () => {
    const runner = latest(async () => {
      throw new ResearchError('server', 'boom');
    }, 0);
    await expect(runner.run(undefined)).rejects.toThrow('boom');
  });
});

describe('sequential()', () => {
  it('runs in order and stops on abort', async () => {
    const order: number[] = [];
    expect(await sequential([1, 2, 3], async (n) => (order.push(n), n * 2))).toEqual([2, 4, 6]);
    expect(order).toEqual([1, 2, 3]);
    const ctrl = new AbortController();
    await expect(
      sequential([1, 2], async (n) => {
        ctrl.abort();
        return n;
      }, ctrl.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
