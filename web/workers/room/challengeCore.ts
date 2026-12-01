/**
 * Friend challenges: the shared contract, payload validation and the
 * per-tossup comparison. Pure (no storage, no clock), so the client imports
 * it too (like chatPolicy.ts).
 *
 * A challenge is N tossups one player played and then sent to a friend. Both
 * play the exact same snapshot; each side stores numbers only (buzz word,
 * length, points, verdict), never the typed answer.
 */

import { filterMessage } from './chatFilter';

export const CHALLENGE_MIN_TOSSUPS = 1;
export const CHALLENGE_MAX_TOSSUPS = 10;
/** Sends per sender per rolling 24 hours. */
export const CHALLENGE_DAILY_LIMIT = 20;
/** How many challenges the list returns. */
export const CHALLENGE_LIST_MAX = 50;

export const CHALLENGE_FRIENDS_ONLY_ERROR = 'You can only challenge friends.';
export const CHALLENGE_REJECTED_SET_ERROR = "That set can't be sent. Try a different set.";

const FIELD_MAX = {
  id: 120,
  question: 6000,
  answer: 1500,
  category: 60,
  subcategory: 80,
  setName: 160,
} as const;

/** A tossup as both players see it. Mirrors src/types.ts `Tossup`. */
export interface ChallengeTossup {
  id: string;
  question: string;
  questionSanitized: string;
  answer: string;
  answerSanitized: string;
  category: string;
  subcategory: string;
  difficulty: number;
  setName: string;
  setYear: number;
  packetNumber: number;
  questionNumber: number;
  source: 'qbreader' | 'bundled' | 'import';
}

export type ChallengeDirective = 'accept' | 'prompt' | 'reject';

/** One side's outcome on one tossup. */
export interface ChallengeResult {
  /** 0-based last word revealed at the buzz; null = answered at the end / never buzzed. */
  buzzWordIndex: number | null;
  totalWords: number;
  points: number;
  directive: ChallengeDirective | null;
}

export type ChallengeStatus = 'your_turn' | 'their_turn' | 'done';

export interface ChallengePeer {
  userId: number;
  username: string;
}

/** A row in the Challenges list, from the caller's side. */
export interface ChallengeSummary {
  id: number;
  /** 'sent' = you made it; 'received' = a friend sent it to you. */
  direction: 'sent' | 'received';
  peer: ChallengePeer;
  n: number;
  createdAt: number;
  status: ChallengeStatus;
  /** Your total, once you have played. */
  myTotal: number | null;
  /** Their total: only once you have played too, so nobody plays to a target. */
  theirTotal: number | null;
}

export interface ChallengeDetail extends ChallengeSummary {
  tossups: ChallengeTossup[];
  mine: ChallengeResult[] | null;
  /** Only once you have played. */
  theirs: ChallengeResult[] | null;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function str(v: unknown, max: number, required = true): string | null {
  if (typeof v !== 'string') return required ? null : '';
  if (v.length > max) return null;
  if (required && v.trim().length === 0) return null;
  return v;
}

function int(v: unknown, lo: number, hi: number): number | null {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) return null;
  return v;
}

/**
 * Runs a long text through the chat filter in chunks (the filter caps a
 * single message at 500 characters). Swears are masked like chat; a slur or
 * explicit term anywhere refuses the whole set. Text the filter leaves alone
 * is kept byte for byte.
 */
export function filterLongText(text: string): { ok: true; text: string } | { ok: false } {
  if (text.length === 0) return { ok: true, text };
  // Split into whitespace-separated pieces, keeping the separators.
  const parts = text.split(/(\s+)/);
  const chunks: string[] = [];
  let cur = '';
  for (const p of parts) {
    if (cur.length + p.length > 400 && cur.length > 0) {
      chunks.push(cur);
      cur = '';
    }
    cur += p;
  }
  if (cur.length > 0) chunks.push(cur);

  let out = '';
  for (const chunk of chunks) {
    const core = chunk.trim();
    if (core.length === 0) {
      out += chunk;
      continue;
    }
    // A single unbroken run longer than the filter allows is not prose.
    if (core.length > 500) return { ok: false };
    const r = filterMessage(core);
    if (!r.ok) {
      if (r.reason === 'blocked_language') return { ok: false };
      out += chunk;
      continue;
    }
    if (r.body === core) {
      out += chunk;
    } else {
      const lead = chunk.slice(0, chunk.indexOf(core));
      const tail = chunk.slice(chunk.indexOf(core) + core.length);
      out += lead + r.body + tail;
    }
  }
  return { ok: true, text: out };
}

/** Coerces one tossup from a request body; null when it is malformed. */
export function parseChallengeTossup(raw: unknown): ChallengeTossup | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id, FIELD_MAX.id);
  const question = str(r.question, FIELD_MAX.question);
  const questionSanitized = str(r.questionSanitized, FIELD_MAX.question);
  const answer = str(r.answer, FIELD_MAX.answer, false);
  const answerSanitized = str(r.answerSanitized, FIELD_MAX.answer);
  const category = str(r.category, FIELD_MAX.category);
  const subcategory = str(r.subcategory, FIELD_MAX.subcategory, false);
  const setName = str(r.setName, FIELD_MAX.setName, false);
  const difficulty = int(r.difficulty, 0, 10);
  const setYear = int(r.setYear ?? 0, 0, 3000);
  const packetNumber = int(r.packetNumber ?? 0, 0, 10000);
  const questionNumber = int(r.questionNumber ?? 0, 0, 10000);
  const source = r.source === 'qbreader' || r.source === 'bundled' || r.source === 'import' ? r.source : null;
  if (
    id === null ||
    question === null ||
    questionSanitized === null ||
    answer === null ||
    answerSanitized === null ||
    category === null ||
    subcategory === null ||
    setName === null ||
    difficulty === null ||
    setYear === null ||
    packetNumber === null ||
    questionNumber === null ||
    source === null
  ) {
    return null;
  }
  return {
    id,
    question,
    questionSanitized,
    answer,
    answerSanitized,
    category,
    subcategory,
    difficulty,
    setName,
    setYear,
    packetNumber,
    questionNumber,
    source,
  };
}

/**
 * Every text field a friend will see goes through the chat filter. Returns
 * null when the set carries blocked language.
 */
export function filterChallengeTossup(t: ChallengeTossup): ChallengeTossup | null {
  const out = { ...t };
  const fields = [
    'id',
    'question',
    'questionSanitized',
    'answer',
    'answerSanitized',
    'category',
    'subcategory',
    'setName',
  ] as const;
  for (const f of fields) {
    const r = filterLongText(t[f]);
    if (!r.ok) return null;
    out[f] = r.text;
  }
  return out;
}

const POINTS = new Set([-5, 0, 10, 15]);

export function parseChallengeResult(raw: unknown): ChallengeResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const totalWords = int(r.totalWords, 0, 5000);
  if (totalWords === null) return null;
  let buzzWordIndex: number | null = null;
  if (r.buzzWordIndex !== null && r.buzzWordIndex !== undefined) {
    buzzWordIndex = int(r.buzzWordIndex, 0, Math.max(0, totalWords - 1));
    if (buzzWordIndex === null) return null;
  }
  const points = typeof r.points === 'number' && POINTS.has(r.points) ? r.points : null;
  if (points === null) return null;
  const directive =
    r.directive === 'accept' || r.directive === 'prompt' || r.directive === 'reject'
      ? r.directive
      : r.directive === null || r.directive === undefined
        ? null
        : undefined;
  if (directive === undefined) return null;
  return { buzzWordIndex, totalWords, points, directive };
}

/** A full results array of exactly `n` entries, or null. */
export function parseChallengeResults(raw: unknown, n: number): ChallengeResult[] | null {
  if (!Array.isArray(raw) || raw.length !== n) return null;
  const out: ChallengeResult[] = [];
  for (const r of raw) {
    const p = parseChallengeResult(r);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

export function totalPoints(results: readonly ChallengeResult[]): number {
  return results.reduce((s, r) => s + r.points, 0);
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export type RowWinner = 'me' | 'them' | 'tie';

export interface ComparisonRow {
  index: number;
  answer: string;
  category: string;
  mine: ChallengeResult | null;
  theirs: ChallengeResult | null;
  winner: RowWinner;
}

export interface Comparison {
  rows: ComparisonRow[];
  myTotal: number;
  theirTotal: number;
  /** Tossups each side took. Ties count for nobody. */
  myWins: number;
  theirWins: number;
  winner: RowWinner;
}

/** Share of the question heard at the buzz (1 = the whole thing). */
export function buzzDepth(r: ChallengeResult): number {
  if (r.buzzWordIndex === null || r.totalWords <= 0) return 1;
  return (r.buzzWordIndex + 1) / r.totalWords;
}

/**
 * Who took one tossup: more points wins; when both got it right for the
 * same points, the earlier buzz wins. Anything else is a tie.
 */
export function rowWinner(mine: ChallengeResult | null, theirs: ChallengeResult | null): RowWinner {
  if (!mine || !theirs) return 'tie';
  if (mine.points !== theirs.points) return mine.points > theirs.points ? 'me' : 'them';
  if (mine.points > 0) {
    const a = buzzDepth(mine);
    const b = buzzDepth(theirs);
    if (a < b) return 'me';
    if (b < a) return 'them';
  }
  return 'tie';
}

export function compareChallenge(
  tossups: readonly Pick<ChallengeTossup, 'answerSanitized' | 'category'>[],
  mine: readonly ChallengeResult[] | null,
  theirs: readonly ChallengeResult[] | null,
): Comparison {
  const rows: ComparisonRow[] = tossups.map((t, index) => {
    const m = mine?.[index] ?? null;
    const th = theirs?.[index] ?? null;
    return {
      index,
      answer: t.answerSanitized.split(/[[(]/)[0]?.trim() || t.answerSanitized,
      category: t.category,
      mine: m,
      theirs: th,
      winner: rowWinner(m, th),
    };
  });
  const myTotal = mine ? totalPoints(mine) : 0;
  const theirTotal = theirs ? totalPoints(theirs) : 0;
  const myWins = rows.filter((r) => r.winner === 'me').length;
  const theirWins = rows.filter((r) => r.winner === 'them').length;
  const winner: RowWinner =
    myTotal !== theirTotal
      ? myTotal > theirTotal
        ? 'me'
        : 'them'
      : myWins !== theirWins
        ? myWins > theirWins
          ? 'me'
          : 'them'
        : 'tie';
  return { rows, myTotal, theirTotal, myWins, theirWins, winner };
}
