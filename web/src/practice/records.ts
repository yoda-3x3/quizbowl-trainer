/**
 * Per-device records for the practice modes: personal bests, First Lines
 * accuracy and Coach Mode's per-clue buzz depth.
 *
 * These are mode-specific readouts, not stats: the attempt log stays the one
 * stats substrate, and First Lines / Coach still log their tossups there. Every
 * storage access is wrapped, because localStorage throws in private mode and
 * when site data is blocked; a record that cannot be saved just isn't.
 */

const PREFIX = 'qbt.practice.';

function read<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    return parsed === null || parsed === undefined ? fallback : (parsed as T);
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* storage blocked: the record lives for this session only */
  }
}

// ---------------------------------------------------------------------------
// Personal bests
// ---------------------------------------------------------------------------

export type BestKey = 'lightning' | 'fastcalc';

export function readBest(mode: BestKey): number {
  const n = read<unknown>(`best.${mode}`, 0);
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

/** Stores `score` when it beats the old best. */
export function recordBest(mode: BestKey, score: number): { best: number; isNew: boolean } {
  const old = readBest(mode);
  if (score > old) {
    write(`best.${mode}`, score);
    return { best: score, isNew: true };
  }
  return { best: old, isNew: false };
}

// ---------------------------------------------------------------------------
// First Lines accuracy
// ---------------------------------------------------------------------------

export interface Tally {
  attempts: number;
  correct: number;
}

const EMPTY_TALLY: Tally = { attempts: 0, correct: 0 };

function cleanTally(t: unknown): Tally {
  if (!t || typeof t !== 'object') return { ...EMPTY_TALLY };
  const r = t as Record<string, unknown>;
  const attempts = typeof r.attempts === 'number' && r.attempts >= 0 ? Math.floor(r.attempts) : 0;
  const correct = typeof r.correct === 'number' && r.correct >= 0 ? Math.floor(r.correct) : 0;
  return { attempts, correct: Math.min(correct, attempts) };
}

export function addToTally(t: Tally, correct: boolean): Tally {
  return { attempts: t.attempts + 1, correct: t.correct + (correct ? 1 : 0) };
}

export function readFirstLines(): Tally {
  return cleanTally(read<unknown>('firstLines', null));
}

export function recordFirstLine(correct: boolean): Tally {
  const next = addToTally(readFirstLines(), correct);
  write('firstLines', next);
  return next;
}

// ---------------------------------------------------------------------------
// Coach Mode depth
// ---------------------------------------------------------------------------

/** Buzzes on clue N and later share the last bucket. */
export const DEPTH_BUCKETS = 6;

/**
 * Index 0 = buzzed on clue 1, ..., DEPTH_BUCKETS - 1 = clue 6 or later.
 * `giveaway` counts answers given only after every clue was shown.
 */
export interface DepthStats {
  byClue: Tally[];
  giveaway: Tally;
}

export function emptyDepth(): DepthStats {
  return {
    byClue: Array.from({ length: DEPTH_BUCKETS }, () => ({ ...EMPTY_TALLY })),
    giveaway: { ...EMPTY_TALLY },
  };
}

/**
 * Adds one answer. `clue` is the 1-based clue number the player buzzed on, or
 * null when they waited for the whole question.
 */
export function addDepth(stats: DepthStats, clue: number | null, correct: boolean): DepthStats {
  if (clue === null) {
    return { byClue: stats.byClue, giveaway: addToTally(stats.giveaway, correct) };
  }
  const bucket = Math.min(Math.max(1, Math.floor(clue)), DEPTH_BUCKETS) - 1;
  const byClue = stats.byClue.map((t, i) => (i === bucket ? addToTally(t, correct) : t));
  return { byClue, giveaway: stats.giveaway };
}

function cleanDepth(raw: unknown): DepthStats {
  const out = emptyDepth();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as { byClue?: unknown; giveaway?: unknown };
  if (Array.isArray(r.byClue)) {
    out.byClue = out.byClue.map((_, i) => cleanTally(r.byClue && (r.byClue as unknown[])[i]));
  }
  out.giveaway = cleanTally(r.giveaway);
  return out;
}

export function readDepth(): DepthStats {
  return cleanDepth(read<unknown>('coachDepth', null));
}

export function recordDepth(clue: number | null, correct: boolean): DepthStats {
  const next = addDepth(readDepth(), clue, correct);
  write('coachDepth', next);
  return next;
}
