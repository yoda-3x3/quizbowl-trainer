/**
 * Recorded QB Reader responses (captured 2026-11-30, trimmed to small pages)
 * and helpers to serve them through a fake fetch. No test makes a live call.
 */

import hamletRaw from './fixtures/query-answer-hamlet.json';
import mitoRaw from './fixtures/query-answer-mitochondrion.json';
import jestRaw from './fixtures/query-question-infinite-jest.json';
import randomLitRaw from './fixtures/random-tossup-literature.json';
import freqLitRaw from './fixtures/frequency-list-literature.json';
import { parseQueryResponse, parseRandomResponse } from '../qbsearch';
import type { Tossup } from '../../types';

export const raw = {
  hamlet: hamletRaw as unknown,
  mito: mitoRaw as unknown,
  jest: jestRaw as unknown,
  randomLit: randomLitRaw as unknown,
  freqLit: freqLitRaw as unknown,
};

/** `/api/query?q=Hamlet&searchType=answer&exactPhrase=true&maxReturnLength=6` */
export const hamlet: Tossup[] = parseQueryResponse(hamletRaw).tossups;
/** `/api/query?q=Mitochondrion&searchType=answer&maxReturnLength=6` */
export const mito: Tossup[] = parseQueryResponse(mitoRaw).tossups;
/** `/api/query?q=infinite jest&searchType=question&exactPhrase=true&maxReturnLength=5` */
export const infiniteJest: Tossup[] = parseQueryResponse(jestRaw).tossups;
/** `/api/random-tossup?categories=Literature&number=4&difficulties=3,4` */
export const randomLit: Tossup[] = parseRandomResponse(randomLitRaw);

export interface FakeResponse {
  status?: number;
  body?: unknown;
  throws?: boolean;
}

/** A fetch stand-in that answers by URL substring and records every call. */
export function fakeFetch(routes: Record<string, FakeResponse>) {
  const calls: string[] = [];
  const fn = async (url: string, init?: { signal?: AbortSignal }) => {
    calls.push(url);
    if (init?.signal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    const match = Object.keys(routes).find((k) => url.includes(k));
    const r = match ? routes[match]! : { status: 404, body: {} };
    if (r.throws) throw new TypeError('Failed to fetch');
    const status = r.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => r.body,
    };
  };
  return { fn, calls };
}

/** A minimal in-memory Storage. */
export function memoryStorage(quota = Infinity) {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const used = [...map.values()].reduce((s, x) => s + x.length, 0);
      if (used + v.length > quota) throw new Error('QuotaExceededError');
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}
