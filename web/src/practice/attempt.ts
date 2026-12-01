/**
 * Attempt events for the clue-based modes (First Lines, Coach Mode).
 *
 * They log as ordinary tossups because that is what they are: a buzz at a
 * known word of a real tossup. Built from the same parsed word array as the
 * Tossup screen and scored by the same `scoreTossup`, so powers, negs, buzz
 * depth and the Learn tab's missed-question review all read them correctly.
 *
 * Lightning and Fast Calculations do not log: a giveaway seen on its own is
 * not a heard tossup, and an arithmetic drill is not a question at all, so
 * either would skew accuracy and buzz-point stats.
 */

import { scoreTossup } from '../engine/scoring';
import type { AttemptEvent, Directive, Tossup } from '../types';
import type { SplitQuestion } from './clues';

export interface ClueAttemptInput {
  tossup: Tossup;
  split: SplitQuestion;
  /** Last word seen at the buzz; null = answered after the whole question. */
  buzzWordIndex: number | null;
  given: string;
  directive: Exclude<Directive, 'prompt'>;
  msToAnswer: number | null;
  now: number;
}

export function clueAttempt(input: ClueAttemptInput): {
  event: AttemptEvent;
  points: number;
  powered: boolean;
} {
  const { tossup, split, buzzWordIndex, given, directive, msToAnswer, now } = input;
  const outcome = scoreTossup({
    buzzWordIndex,
    powerIndex: split.powerIndex,
    correct: directive === 'accept',
  });
  const event: AttemptEvent = {
    id: `${tossup.id}-${now}`,
    at: now,
    mode: 'tossup',
    questionId: tossup.id,
    category: tossup.category,
    subcategory: tossup.subcategory,
    difficulty: tossup.difficulty,
    buzzWordIndex,
    totalWords: split.words.length,
    powerWordIndex: split.powerIndex,
    givenAnswer: given,
    directive,
    points: outcome.points,
    msToAnswer,
    questionSnapshot: {
      questionSanitized: tossup.questionSanitized,
      answerSanitized: tossup.answerSanitized,
      setName: tossup.setName,
    },
  };
  return { event, points: outcome.points, powered: outcome.powered };
}

/**
 * Where a buzz after `shown` clues lands: the clue number for the depth table
 * and the word index for the log. Once every clue is out, the answer counts
 * as given at the end of the question (no clue number, no buzz index).
 */
export function buzzPoint(
  split: SplitQuestion,
  shown: number,
): { clue: number | null; buzzWordIndex: number | null } {
  const n = split.clues.length;
  if (shown >= n) return { clue: null, buzzWordIndex: null };
  const clue = Math.max(1, shown);
  return { clue, buzzWordIndex: split.clues[clue - 1]!.endWord };
}
