/**
 * Browser-side client for QB Reader's public API, used by the Research tools.
 *
 * Endpoints (documented at https://www.qbreader.org/tools/api-docs/):
 *  - GET /api/query           full-text search over questions or answerlines
 *  - GET /api/frequency-list  most-asked answers for a category
 *  - GET /api/random-tossup   random tossups by category/difficulty/year
 *
 * QB Reader is a free community service, and a browser cannot send a polite
 * User-Agent, so this client keeps request volume low instead:
 *  - every request goes through one gate that spaces request starts apart,
 *  - results are cached in memory and in sessionStorage (deterministic
 *    queries only; random endpoints are never cached),
 *  - page sizes are capped well below the API maximum,
 *  - callers abort superseded requests, and `latest()` debounces bursts.
 *
 * Errors surface as `ResearchError` with a friendly `message` the screens
 * can show as is.
 */

import { normalizeTossup } from '../data/qbreader';
import type { Category, Tossup } from '../types';

const BASE = 'https://www.qbreader.org/api';

/** Largest page we ever ask for; the API allows 10000. */
export const MAX_PAGE_SIZE = 50;
/** Deepest page any tool may request. */
export const MAX_PAGES = 4;
/** Minimum gap between request starts. QB Reader's limit is 20/s; we stay far below. */
export const MIN_GAP_MS = 350;
/** How long a cached result stays fresh. */
export const CACHE_TTL_MS = 30 * 60 * 1000;
const MEMORY_CAP = 120;
const STORAGE_PREFIX = 'qbt.research.v1:';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ResearchErrorKind = 'network' | 'rate-limit' | 'server' | 'bad-response';

export class ResearchError extends Error {
  constructor(
    public kind: ResearchErrorKind,
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = 'ResearchError';
  }
}

export function isAbort(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: string }).name === 'AbortError'
  );
}

function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

/** A message for any thrown value, suitable for an error banner. */
export function friendlyMessage(err: unknown): string {
  if (err instanceof ResearchError) return err.message;
  return 'Something went wrong while asking QB Reader. Try again.';
}

// ---------------------------------------------------------------------------
// Configuration (tests swap fetch, storage and the clock)
// ---------------------------------------------------------------------------

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(i: number): string | null;
  readonly length: number;
}

interface Config {
  fetch: FetchLike;
  storage: StorageLike | null;
  now(): number;
  minGapMs: number;
  sleep(ms: number): Promise<void>;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function defaultConfig(): Config {
  return {
    fetch: (url, init) => fetch(url, init),
    storage: defaultStorage(),
    now: () => Date.now(),
    minGapMs: MIN_GAP_MS,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

let config: Config = defaultConfig();
const memory = new Map<string, { at: number; value: unknown }>();
let nextSlot = 0;
let requestCount = 0;

/** Test hook: override pieces of the environment. Resets caches. */
export function configureQbSearch(patch: Partial<Config>): void {
  config = { ...config, ...patch };
  memory.clear();
  nextSlot = 0;
  requestCount = 0;
}

/** Test hook: restore defaults and clear every cache. */
export function resetQbSearch(): void {
  config = defaultConfig();
  memory.clear();
  nextSlot = 0;
  requestCount = 0;
}

/** Network requests actually sent since the last reset (cache hits excluded). */
export function requestsSent(): number {
  return requestCount;
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

function cacheGet<T>(key: string): T | undefined {
  const now = config.now();
  const hit = memory.get(key);
  if (hit) {
    if (now - hit.at < CACHE_TTL_MS) {
      // Refresh LRU order.
      memory.delete(key);
      memory.set(key, hit);
      return hit.value as T;
    }
    memory.delete(key);
  }
  const store = config.storage;
  if (!store) return undefined;
  try {
    const raw = store.getItem(STORAGE_PREFIX + key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { at: number; value: T };
    if (now - parsed.at >= CACHE_TTL_MS) {
      store.removeItem(STORAGE_PREFIX + key);
      return undefined;
    }
    memory.set(key, { at: parsed.at, value: parsed.value });
    return parsed.value;
  } catch {
    return undefined;
  }
}

function cacheSet(key: string, value: unknown): void {
  const at = config.now();
  memory.set(key, { at, value });
  while (memory.size > MEMORY_CAP) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
  const store = config.storage;
  if (!store) return;
  const payload = JSON.stringify({ at, value });
  try {
    store.setItem(STORAGE_PREFIX + key, payload);
  } catch {
    // Quota: drop our own older entries and try once more, then give up.
    try {
      evictStorage(store);
      store.setItem(STORAGE_PREFIX + key, payload);
    } catch {
      /* session cache is best-effort */
    }
  }
}

function evictStorage(store: StorageLike): void {
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && k.startsWith(STORAGE_PREFIX)) keys.push(k);
  }
  // Drop the older half by stored timestamp.
  const dated = keys.map((k) => {
    try {
      return { k, at: (JSON.parse(store.getItem(k) ?? '{}') as { at?: number }).at ?? 0 };
    } catch {
      return { k, at: 0 };
    }
  });
  dated.sort((a, b) => a.at - b.at);
  for (const { k } of dated.slice(0, Math.max(1, Math.ceil(dated.length / 2)))) {
    store.removeItem(k);
  }
}

// ---------------------------------------------------------------------------
// Request gate + fetch
// ---------------------------------------------------------------------------

/** Waits for this request's turn so request starts are spaced `minGapMs` apart. */
async function gate(signal?: AbortSignal): Promise<void> {
  const now = config.now();
  const slot = Math.max(now, nextSlot);
  nextSlot = slot + config.minGapMs;
  const wait = slot - now;
  if (wait > 0) await config.sleep(wait);
  if (signal?.aborted) throw abortError();
}

async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
  if (signal?.aborted) throw abortError();
  await gate(signal);
  requestCount++;
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await config.fetch(url, signal ? { signal } : undefined);
  } catch (err) {
    if (isAbort(err) || signal?.aborted) throw abortError();
    throw new ResearchError(
      'network',
      "Couldn't reach QB Reader. Check your connection and try again.",
    );
  }
  if (res.status === 429) {
    throw new ResearchError(
      'rate-limit',
      'QB Reader asked us to slow down. Wait a few seconds, then try again.',
      429,
    );
  }
  if (!res.ok) {
    throw new ResearchError(
      'server',
      `QB Reader had a problem (HTTP ${res.status}). Try again in a minute.`,
      res.status,
    );
  }
  try {
    return await res.json();
  } catch {
    throw new ResearchError('bad-response', 'QB Reader sent something we could not read. Try again.');
  }
}

// ---------------------------------------------------------------------------
// /api/query
// ---------------------------------------------------------------------------

export interface QueryParams {
  q: string;
  /** Where to look: question text, answerlines, or both. Default "all". */
  searchType?: 'question' | 'answer' | 'all';
  /** Match whole words only. */
  exactPhrase?: boolean;
  /** Treat `q` as a regular expression. */
  regex?: boolean;
  /** Keywords in any order. */
  ignoreWordOrder?: boolean;
  /** Shuffle results. Randomized queries are never cached. */
  randomize?: boolean;
  categories?: readonly string[];
  subcategories?: readonly string[];
  difficulties?: readonly number[];
  minYear?: number;
  maxYear?: number;
  /** Page size, clamped to 1..MAX_PAGE_SIZE. Default 25. */
  max?: number;
  /** 1-based page, clamped to 1..MAX_PAGES. */
  page?: number;
}

export interface QueryResult {
  /** Total tossups matching, across all pages. */
  count: number;
  tossups: Tossup[];
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

/** The /api/query URL for these params. Param order is fixed so it doubles as a cache key. */
export function buildQueryUrl(p: QueryParams): string {
  const s = new URLSearchParams();
  s.set('q', p.q.trim());
  s.set('questionType', 'tossup');
  s.set('searchType', p.searchType ?? 'all');
  if (p.exactPhrase) s.set('exactPhrase', 'true');
  if (p.regex) s.set('regex', 'true');
  if (p.ignoreWordOrder) s.set('ignoreWordOrder', 'true');
  if (p.randomize) s.set('randomize', 'true');
  if (p.categories && p.categories.length > 0) s.set('categories', [...p.categories].sort().join(','));
  if (p.subcategories && p.subcategories.length > 0) s.set('subcategories', [...p.subcategories].sort().join(','));
  if (p.difficulties && p.difficulties.length > 0) {
    s.set('difficulties', [...p.difficulties].sort((a, b) => a - b).join(','));
  }
  if (p.minYear !== undefined) s.set('minYear', String(p.minYear));
  if (p.maxYear !== undefined) s.set('maxYear', String(p.maxYear));
  s.set('maxReturnLength', String(clamp(p.max ?? 25, 1, MAX_PAGE_SIZE)));
  s.set('tossupPagination', String(clamp(p.page ?? 1, 1, MAX_PAGES)));
  return `${BASE}/query?${s.toString()}`;
}

/** Parses a /api/query response body. Tolerates missing pieces. */
export function parseQueryResponse(data: unknown): QueryResult {
  const t = (data as { tossups?: { count?: unknown; questionArray?: unknown } } | null)?.tossups;
  const arr = Array.isArray(t?.questionArray) ? (t?.questionArray as unknown[]) : [];
  const tossups = arr
    .map((raw) => normalizeTossup(raw as Parameters<typeof normalizeTossup>[0]))
    .filter((x): x is Tossup => x !== null);
  const count = typeof t?.count === 'number' ? t.count : tossups.length;
  return { count, tossups };
}

export interface RequestOptions {
  signal?: AbortSignal;
}

/** Searches tossups. Empty queries resolve to nothing without a request. */
export async function searchTossups(p: QueryParams, opts: RequestOptions = {}): Promise<QueryResult> {
  if (p.q.trim() === '') return { count: 0, tossups: [] };
  const url = buildQueryUrl(p);
  const cacheable = !p.randomize;
  if (cacheable) {
    const hit = cacheGet<QueryResult>(url);
    if (hit) return hit;
  }
  const result = parseQueryResponse(await getJson(url, opts.signal));
  if (cacheable) cacheSet(url, result);
  return result;
}

// ---------------------------------------------------------------------------
// /api/frequency-list
// ---------------------------------------------------------------------------

export interface FrequentAnswer {
  answer: string;
  count: number;
}

export interface FrequencyParams {
  category?: string;
  subcategory?: string;
  difficulties?: readonly number[];
  limit?: number;
}

export function buildFrequencyUrl(p: FrequencyParams): string {
  const s = new URLSearchParams();
  if (p.category) s.set('category', p.category);
  if (p.subcategory) s.set('subcategory', p.subcategory);
  if (p.difficulties && p.difficulties.length > 0) {
    s.set('difficulties', [...p.difficulties].sort((a, b) => a - b).join(','));
  }
  s.set('questionType', 'tossup');
  s.set('limit', String(clamp(p.limit ?? 30, 1, 100)));
  return `${BASE}/frequency-list?${s.toString()}`;
}

/** Parses /api/frequency-list. The docs name the field `frequency`; the live API sends `count`. */
export function parseFrequencyResponse(data: unknown): FrequentAnswer[] {
  const rows = (data as { frequencyList?: unknown } | null)?.frequencyList;
  if (!Array.isArray(rows)) return [];
  const out: FrequentAnswer[] = [];
  for (const row of rows) {
    const r = row as { answer?: string; answer_normalized?: string; _id?: string; count?: number; frequency?: number };
    const answer = r.answer ?? r.answer_normalized ?? r._id;
    if (!answer) continue;
    out.push({ answer, count: r.count ?? r.frequency ?? 0 });
  }
  return out;
}

export async function frequencyList(p: FrequencyParams, opts: RequestOptions = {}): Promise<FrequentAnswer[]> {
  if (!p.category && !p.subcategory) return [];
  const url = buildFrequencyUrl(p);
  const hit = cacheGet<FrequentAnswer[]>(url);
  if (hit) return hit;
  const rows = parseFrequencyResponse(await getJson(url, opts.signal));
  cacheSet(url, rows);
  return rows;
}

// ---------------------------------------------------------------------------
// /api/random-tossup
// ---------------------------------------------------------------------------

export interface RandomParams {
  categories?: readonly Category[];
  difficulties?: readonly number[];
  minYear?: number;
  maxYear?: number;
  /** How many, clamped to 1..MAX_PAGE_SIZE. */
  number: number;
  standardOnly?: boolean;
}

export function buildRandomUrl(p: RandomParams): string {
  const s = new URLSearchParams();
  s.set('number', String(clamp(p.number, 1, MAX_PAGE_SIZE)));
  if (p.categories && p.categories.length > 0) s.set('categories', p.categories.join(','));
  if (p.difficulties && p.difficulties.length > 0) s.set('difficulties', p.difficulties.join(','));
  if (p.minYear !== undefined) s.set('minYear', String(p.minYear));
  if (p.maxYear !== undefined) s.set('maxYear', String(p.maxYear));
  if (p.standardOnly) s.set('standardOnly', 'true');
  return `${BASE}/random-tossup?${s.toString()}`;
}

export function parseRandomResponse(data: unknown): Tossup[] {
  const arr = (data as { tossups?: unknown } | null)?.tossups;
  if (!Array.isArray(arr)) return [];
  return arr
    .map((raw) => normalizeTossup(raw as Parameters<typeof normalizeTossup>[0]))
    .filter((x): x is Tossup => x !== null);
}

/** Random tossups. Never cached: the point is a fresh draw. */
export async function randomTossups(p: RandomParams, opts: RequestOptions = {}): Promise<Tossup[]> {
  return parseRandomResponse(await getJson(buildRandomUrl(p), opts.signal));
}

// ---------------------------------------------------------------------------
// Debounce + abort-on-new-query
// ---------------------------------------------------------------------------

export interface Latest<A, R> {
  /**
   * Runs `fn` after the debounce window, aborting whatever this runner had in
   * flight. Resolves with the result, or with `undefined` when superseded.
   */
  run(args: A): Promise<R | undefined>;
  /** Aborts the pending and in-flight call. */
  cancel(): void;
}

/**
 * Wraps an abortable async function so only the latest call wins: a new
 * call cancels the debounce timer of the previous one and aborts its request.
 */
export function latest<A, R>(
  fn: (args: A, signal: AbortSignal) => Promise<R>,
  debounceMs = 300,
  timers: {
    set(cb: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  } = {
    set: (cb, ms) => setTimeout(cb, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
): Latest<A, R> {
  let controller: AbortController | null = null;
  let timer: unknown = null;
  let settlePending: ((v: undefined) => void) | null = null;

  const cancel = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
    settlePending?.(undefined);
    settlePending = null;
    controller?.abort();
    controller = null;
  };

  return {
    cancel,
    run(args) {
      cancel();
      const mine = new AbortController();
      controller = mine;
      return new Promise<R | undefined>((resolve, reject) => {
        settlePending = resolve;
        timer = timers.set(() => {
          timer = null;
          settlePending = null;
          fn(args, mine.signal).then(
            (r) => resolve(mine.signal.aborted ? undefined : r),
            (err) => (isAbort(err) || mine.signal.aborted ? resolve(undefined) : reject(err)),
          );
        }, debounceMs);
      });
    },
  };
}

/** Runs async tasks one after another, stopping early on abort. */
export async function sequential<T, R>(
  items: readonly T[],
  task: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i++) {
    if (signal?.aborted) throw abortError();
    out.push(await task(items[i] as T, i));
  }
  return out;
}
