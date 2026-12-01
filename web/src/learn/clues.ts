/**
 * Clue-level views of a tossup: splitting it into sentences (clues) on the
 * same word indexes the reader uses (engine/power.ts `parseQuestion`), and
 * Missed Clues, the review cards built from the exact clue near a bad buzz.
 */

import { parseQuestion } from '../engine/power';
import type { AttemptEvent, Category } from '../types';

export interface Clue {
  text: string;
  /** First and last word index (inclusive) in `parseQuestion(...).words`. */
  start: number;
  end: number;
}

const ABBREVIATIONS = new Set([
  'mr.', 'mrs.', 'ms.', 'dr.', 'st.', 'mt.', 'ft.', 'jr.', 'sr.', 'vs.', 'no.',
  'e.g.', 'i.e.', 'etc.', 'u.s.', 'u.k.', 'ca.', 'c.', 'vol.', 'op.', 'gen.',
  'col.', 'lt.', 'capt.', 'sgt.', 'rev.', 'fr.', 'pt.', 'fig.',
]);

function endsSentence(word: string, next: string | undefined): boolean {
  if (next === undefined) return true;
  if (!/[.?!]["'”’)\]]*$/.test(word)) return false;
  const bare = word.replace(/["'”’)\]]+$/, '').toLowerCase();
  if (ABBREVIATIONS.has(bare)) return false;
  // A single initial like "J." is a name, not a sentence end.
  if (/^[a-z]\.$/i.test(bare)) return false;
  return /^["'“‘(\[]?[A-Z0-9]/.test(next);
}

/** The tossup's sentences, in order. Always at least one for non-empty text. */
export function splitClues(questionSanitized: string): Clue[] {
  const { words } = parseQuestion(questionSanitized);
  const clues: Clue[] = [];
  let start = 0;
  for (let i = 0; i < words.length; i++) {
    if (endsSentence(words[i]!, words[i + 1])) {
      clues.push({ text: words.slice(start, i + 1).join(' '), start, end: i });
      start = i + 1;
    }
  }
  return clues;
}

/** Index of the clue containing `wordIndex` (clamped into range). */
export function clueIndexAt(clues: Clue[], wordIndex: number): number {
  if (clues.length === 0) return -1;
  for (let i = 0; i < clues.length; i++) if (wordIndex <= clues[i]!.end) return i;
  return clues.length - 1;
}

// ---------------------------------------------------------------------------
// Missed Clues
// ---------------------------------------------------------------------------

export type MissKind = 'neg' | 'late' | 'miss';

export interface ClueCard {
  /** Stable per question: `m:<questionId>`. */
  id: string;
  questionId: string;
  kind: MissKind;
  clue: string;
  /** Position of the clue in the question, for "clue 3 of 6". */
  clueIndex: number;
  clueCount: number;
  answer: string;
  category: Category;
  subcategory: string;
  setName: string;
  at: number;
  givenAnswer: string;
  /** Share of the question read at the buzz, null without a buzz. */
  buzzFraction: number | null;
}

export interface MissedClueOptions {
  /** A correct buzz at or past this share of the question counts as late. */
  lateFraction?: number;
  limit?: number;
}

export const LATE_FRACTION = 0.75;

/**
 * One review card per question whose LATEST attempt went badly:
 *  - neg: the clue being read when the wrong buzz came in;
 *  - late: a correct but late buzz, carded on the clue just before the one
 *    that got it (the clue that would have won the tossup earlier);
 *  - miss: no correct answer at all, carded on the last clue before the
 *    giveaway, the latest point most players can get it.
 * A question answered early and correctly since drops out. Newest first.
 */
export function missedClueCards(events: AttemptEvent[], opts: MissedClueOptions = {}): ClueCard[] {
  const { lateFraction = LATE_FRACTION, limit = 60 } = opts;
  const latest = new Map<string, AttemptEvent>();
  for (const e of events) {
    if (e.mode !== 'tossup' || !e.questionSnapshot?.questionSanitized) continue;
    const prev = latest.get(e.questionId);
    if (!prev || e.at > prev.at) latest.set(e.questionId, e);
  }

  const cards: ClueCard[] = [];
  for (const e of latest.values()) {
    const snap = e.questionSnapshot!;
    const clues = splitClues(snap.questionSanitized);
    if (clues.length === 0) continue;
    const correct = e.directive === 'accept';
    const fraction =
      e.buzzWordIndex !== null && e.totalWords > 0 ? (e.buzzWordIndex + 1) / e.totalWords : null;
    const inPower =
      e.buzzWordIndex !== null && e.powerWordIndex !== null && e.buzzWordIndex <= e.powerWordIndex;

    let kind: MissKind;
    let idx: number;
    if (!correct && e.buzzWordIndex !== null && e.points < 0) {
      kind = 'neg';
      idx = clueIndexAt(clues, e.buzzWordIndex);
    } else if (!correct) {
      kind = 'miss';
      idx = Math.max(0, clues.length - 2);
    } else if (fraction !== null && fraction >= lateFraction && !inPower) {
      kind = 'late';
      idx = Math.max(0, clueIndexAt(clues, e.buzzWordIndex!) - 1);
    } else {
      continue;
    }
    cards.push({
      id: `m:${e.questionId}`,
      questionId: e.questionId,
      kind,
      clue: clues[idx]!.text,
      clueIndex: idx,
      clueCount: clues.length,
      answer: snap.answerSanitized,
      category: e.category,
      subcategory: e.subcategory,
      setName: snap.setName,
      at: e.at,
      givenAnswer: e.givenAnswer,
      buzzFraction: fraction,
    });
  }
  cards.sort((a, b) => b.at - a.at);
  return cards.slice(0, limit);
}

export const MISS_KIND_LABEL: Record<MissKind, string> = {
  neg: 'Neg',
  late: 'Late buzz',
  miss: 'Missed',
};
