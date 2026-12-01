/** Shared AttemptEvent builder for the Learn tool tests (not a test file). */

import type { AttemptEvent, Category } from '../../types';

export const Q =
  'This poet wrote of a fly that buzzed when she died. She described a certain slant of light on winter afternoons. ' +
  'For 10 points, name this reclusive poet (*) of Amherst who wrote "Because I could not stop for Death."';

let n = 0;

export function ev(p: Partial<AttemptEvent> & { category?: Category } = {}): AttemptEvent {
  n += 1;
  return {
    id: p.id ?? `e${n}`,
    at: p.at ?? 1_800_000_000_000 + n,
    mode: p.mode ?? 'tossup',
    questionId: p.questionId ?? `q${n}`,
    category: p.category ?? 'Literature',
    subcategory: p.subcategory ?? 'American Literature',
    difficulty: p.difficulty ?? 3,
    buzzWordIndex: p.buzzWordIndex === undefined ? 10 : p.buzzWordIndex,
    totalWords: p.totalWords ?? 40,
    powerWordIndex: p.powerWordIndex === undefined ? 30 : p.powerWordIndex,
    givenAnswer: p.givenAnswer ?? 'dickinson',
    directive: p.directive === undefined ? 'accept' : p.directive,
    points: p.points ?? 10,
    msToAnswer: p.msToAnswer ?? 1000,
    questionSnapshot:
      !('questionSnapshot' in p)
        ? { questionSanitized: Q, answerSanitized: 'Emily Dickinson [accept Dickinson]', setName: 'Test Set' }
        : p.questionSnapshot,
  };
}
