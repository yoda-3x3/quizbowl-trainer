/**
 * Clue splitting for the clue-based practice modes (Lightning, First Lines,
 * Coach Mode).
 *
 * A tossup is a run of sentences, each one a clue, hardest first. The split
 * works on the same word array `parseQuestion` produces, so a clue's word
 * range lines up with the power index and with `buzzWordIndex` in the attempt
 * log: an event logged from here means exactly what a Tossup-screen event
 * with the same indices means.
 */

import { parseQuestion } from '../engine/power';

export interface Clue {
  /** The clue as plain text, power marker removed. */
  text: string;
  /** 0-based index of the clue's first word in the parsed word array. */
  startWord: number;
  /** 0-based index of the clue's last word (inclusive). */
  endWord: number;
}

export interface SplitQuestion {
  words: string[];
  powerIndex: number | null;
  clues: Clue[];
}

/**
 * Words that end in a period without ending a sentence. Lowercased, without
 * the trailing period.
 */
const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'st',
  'sr',
  'jr',
  'mt',
  'ft',
  'vs',
  'v',
  'no',
  'nos',
  'op',
  'ca',
  'c',
  'e.g',
  'i.e',
  'etc',
  'cf',
  'al',
  'gen',
  'col',
  'lt',
  'capt',
  'sgt',
  'gov',
  'pres',
  'rev',
  'fr',
  'prof',
  'vol',
  'ch',
  'fig',
  'approx',
  'u.s',
  'u.k',
  'u.n',
  'd.c',
  'a.d',
  'b.c',
  'b.c.e',
  'c.e',
]);

/** A clue shorter than this many words is folded into the next one. */
const MIN_CLUE_WORDS = 4;

const CLOSERS = /["'”’)\]]+$/;

function endsSentence(word: string, next: string | undefined): boolean {
  if (next === undefined) return true;
  const bare = word.replace(CLOSERS, '');
  if (!/[.!?]$/.test(bare)) return false;
  // "?" and "!" always end; a period needs a closer look.
  if (bare.endsWith('.')) {
    const stem = bare.slice(0, -1).replace(/^["'“‘(\[]+/, '').toLowerCase();
    if (ABBREVIATIONS.has(stem)) return false;
    // A lone initial: "J. R. R. Tolkien", "W. E. B. Du Bois".
    if (/^[a-z]$/i.test(stem)) return false;
  }
  // The next sentence starts with a capital, a digit or an opening quote.
  return /^["'“‘(\[]*[A-Z0-9]/.test(next);
}

/** Splits a tossup's sanitized text into clues (sentences). */
export function splitClues(questionSanitized: string): SplitQuestion {
  const { words, powerIndex } = parseQuestion(questionSanitized);
  const raw: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (let i = 0; i < words.length; i++) {
    if (endsSentence(words[i]!, words[i + 1])) {
      raw.push({ start, end: i });
      start = i + 1;
    }
  }

  // Fold fragments ("Ha." / "(*)" leftovers) forward so every clue reads as one.
  const merged: Array<{ start: number; end: number }> = [];
  let pending: { start: number; end: number } | null = null;
  for (const r of raw) {
    const cur: { start: number; end: number } = pending ? { start: pending.start, end: r.end } : r;
    if (cur.end - cur.start + 1 < MIN_CLUE_WORDS) {
      pending = cur;
      continue;
    }
    merged.push(cur);
    pending = null;
  }
  if (pending) {
    const last = merged[merged.length - 1];
    if (last) last.end = pending.end;
    else merged.push(pending);
  }

  const clues = merged.map((r) => ({
    text: words.slice(r.start, r.end + 1).join(' '),
    startWord: r.start,
    endWord: r.end,
  }));
  return { words, powerIndex, clues };
}

const GIVEAWAY = /\b(?:for (?:10|ten|15|fifteen|20|twenty) points|ftp)\b/i;

/** A giveaway this short ("For 10 points, name this man.") gets its lead-in. */
const MIN_LIGHTNING_WORDS = 9;

/**
 * The late clue Lightning shows: the "For 10 points" sentence (the last one
 * when there are several), else the last sentence. When that alone is too
 * thin to answer from, the clue before it is included too.
 */
export function lightningClue(questionSanitized: string): string | null {
  const { clues } = splitClues(questionSanitized);
  if (clues.length === 0) return null;
  let idx = -1;
  for (let i = clues.length - 1; i >= 0; i--) {
    if (GIVEAWAY.test(clues[i]!.text)) {
      idx = i;
      break;
    }
  }
  if (idx < 0) idx = clues.length - 1;
  const giveaway = clues[idx]!;
  const n = giveaway.endWord - giveaway.startWord + 1;
  if (n < MIN_LIGHTNING_WORDS && idx > 0) {
    return `${clues[idx - 1]!.text} ${giveaway.text}`;
  }
  return giveaway.text;
}

/**
 * The opening of a tossup, for First Lines: its first sentence, or the first
 * third of the words when the question has no sentence break to cut at.
 * `endWord` is the buzz index to log.
 */
export function firstLine(questionSanitized: string): Clue | null {
  const { words, clues } = splitClues(questionSanitized);
  if (words.length === 0) return null;
  const first = clues[0];
  if (first && clues.length > 1) return first;
  const end = Math.max(0, Math.ceil(words.length / 3) - 1);
  return { text: words.slice(0, end + 1).join(' '), startWord: 0, endWord: end };
}
