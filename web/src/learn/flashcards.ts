/**
 * Flashcards with spaced repetition (Leitner boxes).
 *
 * A card is a tossup clue on the front and its answer on the back. Cards come
 * from three places: Missed Clues (the exact clue you missed), starred
 * questions and question folders. A starred or folder card starts on the
 * giveaway and moves to harder (earlier) clues as you climb boxes, so a card
 * you know keeps testing you on less obvious clues.
 *
 * Schedule state lives in userData kind `flashcards`, keyed by card id. It is
 * all this module persists; the cards themselves are rebuilt from the sources.
 */

import { splitClues, type ClueCard } from './clues';
import type { Category } from '../types';

export type CardSource = 'missed' | 'starred' | 'folder';

export interface Flashcard {
  id: string;
  source: CardSource;
  questionId: string;
  /** Every clue, hardest first. */
  clues: string[];
  /** When set, always the front (Missed Clues cards show the clue you missed). */
  fixedFront?: string;
  answer: string;
  category: Category;
  /** Folder name, for folder cards. */
  label?: string;
}

export interface SrState {
  /** Leitner box 0..MAX_BOX. */
  box: number;
  /** Epoch ms the card is next due. */
  due: number;
  reps: number;
  lapses: number;
  last: number;
}

export type Grade = 'again' | 'hard' | 'good' | 'easy';

export const MAX_BOX = 5;
/** Days until due after landing in box n. */
export const INTERVAL_DAYS = [0, 1, 3, 7, 16, 35] as const;
const DAY_MS = 24 * 60 * 60 * 1000;
const AGAIN_MS = 10 * 60 * 1000;

/** The next schedule after grading a card. Pure. */
export function review(state: SrState | undefined, grade: Grade, now: number): SrState {
  const box = state?.box ?? 0;
  const reps = (state?.reps ?? 0) + 1;
  const lapses = state?.lapses ?? 0;
  if (grade === 'again') {
    return { box: 0, due: now + AGAIN_MS, reps, lapses: lapses + 1, last: now };
  }
  let next: number;
  let days: number;
  if (grade === 'hard') {
    next = Math.max(1, box);
    days = Math.max(1, Math.round(INTERVAL_DAYS[next]! / 2));
  } else {
    next = Math.min(MAX_BOX, box + (grade === 'easy' ? 2 : 1));
    days = INTERVAL_DAYS[next]!;
  }
  return { box: next, due: now + days * DAY_MS, reps, lapses, last: now };
}

/** The clue on the front: the fixed one, else harder clues as the box rises. */
export function frontClue(card: Flashcard, state: SrState | undefined): string {
  if (card.fixedFront) return card.fixedFront;
  const n = card.clues.length;
  if (n === 0) return '';
  const box = state?.box ?? 0;
  return card.clues[Math.max(0, n - 1 - box)]!;
}

export function cardsFromClueCards(cards: ClueCard[]): Flashcard[] {
  return cards.map((c) => ({
    id: c.id,
    source: 'missed',
    questionId: c.questionId,
    clues: [c.clue],
    fixedFront: c.clue,
    answer: c.answer,
    category: c.category,
  }));
}

export interface TossupLike {
  id: string;
  questionSanitized: string;
  answerSanitized: string;
  category: Category;
}

export function cardsFromTossups(tossups: TossupLike[], source: 'starred' | 'folder', label?: string): Flashcard[] {
  const prefix = source === 'starred' ? 's' : 'f';
  const out: Flashcard[] = [];
  for (const t of tossups) {
    const clues = splitClues(t.questionSanitized).map((c) => c.text);
    if (clues.length === 0) continue;
    out.push({
      id: `${prefix}:${t.id}`,
      source,
      questionId: t.id,
      clues,
      answer: t.answerSanitized,
      category: t.category,
      ...(label ? { label } : {}),
    });
  }
  return out;
}

export interface Deck {
  /** Due reviews first (oldest due first), then new cards. */
  queue: Flashcard[];
  dueCount: number;
  newCount: number;
  total: number;
  /** Earliest future due time among scheduled cards, or null. */
  nextDue: number | null;
}

/**
 * Today's study queue. One card per question (missed beats starred beats
 * folder, since a missed card carries the exact clue). New cards are capped
 * per session so a big import does not bury the reviews.
 */
export function buildDeck(
  cards: Flashcard[],
  states: Record<string, SrState>,
  now: number,
  opts: { limit?: number; newLimit?: number } = {},
): Deck {
  const { limit = 30, newLimit = 10 } = opts;
  const rank: Record<CardSource, number> = { missed: 0, starred: 1, folder: 2 };
  const byQuestion = new Map<string, Flashcard>();
  for (const c of cards) {
    const cur = byQuestion.get(c.questionId);
    if (!cur || rank[c.source] < rank[cur.source]) byQuestion.set(c.questionId, c);
  }
  const unique = [...byQuestion.values()];
  const due: Flashcard[] = [];
  const fresh: Flashcard[] = [];
  let nextDue: number | null = null;
  for (const c of unique) {
    const s = states[c.id];
    if (!s) fresh.push(c);
    else if (s.due <= now) due.push(c);
    else nextDue = nextDue === null ? s.due : Math.min(nextDue, s.due);
  }
  due.sort((a, b) => states[a.id]!.due - states[b.id]!.due);
  const queue = [...due, ...fresh.slice(0, newLimit)].slice(0, limit);
  return { queue, dueCount: due.length, newCount: fresh.length, total: unique.length, nextDue };
}

/** Narrow an unknown stored value to an SrState, or undefined. */
export function asSrState(v: unknown): SrState | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const s = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const box = n(s.box);
  const due = n(s.due);
  if (box === null || due === null) return undefined;
  return {
    box: Math.max(0, Math.min(MAX_BOX, Math.round(box))),
    due,
    reps: n(s.reps) ?? 0,
    lapses: n(s.lapses) ?? 0,
    last: n(s.last) ?? 0,
  };
}

