import { describe, expect, it } from 'vitest';
import { firstLine, lightningClue, splitClues } from '../clues';
import { clueAttempt } from '../attempt';
import type { Tossup } from '../../types';

const Q =
  'This author wrote about a man who wakes as an insect. ' +
  'Another of his novels follows Josef K. through an absurd trial (*) ' +
  'in which he is never told the charge. Ha. ' +
  'For 10 points, name this author of The Metamorphosis.';

function tossup(questionSanitized: string): Tossup {
  return {
    id: 'q1',
    question: questionSanitized,
    questionSanitized,
    answer: '<b><u>Kafka</u></b>',
    answerSanitized: 'Franz Kafka',
    category: 'Literature',
    subcategory: 'European Literature',
    difficulty: 4,
    setName: 'Test Set',
    setYear: 2024,
    packetNumber: 1,
    questionNumber: 1,
    source: 'qbreader',
  };
}

describe('splitClues', () => {
  it('splits on sentence ends and keeps word ranges contiguous', () => {
    const { words, clues } = splitClues(Q);
    expect(clues).toHaveLength(3);
    expect(clues[0]!.text).toBe('This author wrote about a man who wakes as an insect.');
    expect(clues[0]!.startWord).toBe(0);
    for (let i = 1; i < clues.length; i++) {
      expect(clues[i]!.startWord).toBe(clues[i - 1]!.endWord + 1);
    }
    expect(clues[clues.length - 1]!.endWord).toBe(words.length - 1);
  });

  it('does not split on initials such as "Josef K."', () => {
    const { clues } = splitClues(Q);
    expect(clues[1]!.text).toContain('Josef K. through');
  });

  it('folds a fragment like "Ha." into the next clue', () => {
    const { clues } = splitClues(Q);
    expect(clues[2]!.text.startsWith('Ha. For 10 points')).toBe(true);
  });

  it('drops the power marker and keeps the power index aligned', () => {
    const { words, powerIndex } = splitClues(Q);
    expect(words).not.toContain('(*)');
    expect(words[powerIndex!]).toBe('trial');
  });

  it('keeps abbreviations inside a sentence', () => {
    const { clues } = splitClues(
      'Dr. Jekyll met Mr. Hyde in St. Louis near the U.S. border. That clue is a second sentence here.',
    );
    expect(clues).toHaveLength(2);
  });

  it('handles a question with no sentence break', () => {
    const { clues } = splitClues('name this element with atomic number six');
    expect(clues).toHaveLength(1);
  });

  it('handles empty text', () => {
    expect(splitClues('').clues).toEqual([]);
  });
});

describe('lightningClue', () => {
  it('returns the For 10 points sentence, with a short lead-in folded in', () => {
    expect(lightningClue(Q)).toBe('Ha. For 10 points, name this author of The Metamorphosis.');
  });

  it('adds the previous clue when the giveaway alone is too thin', () => {
    const q =
      'This man led the Long March across China in the nineteen thirties. For 10 points, name this man.';
    expect(lightningClue(q)).toBe(
      'This man led the Long March across China in the nineteen thirties. For 10 points, name this man.',
    );
  });

  it('falls back to the last sentence without a giveaway marker', () => {
    const q = 'This one is the first clue of three. This second clue is in the middle. This third clue is the final and longest one here.';
    expect(lightningClue(q)).toBe('This third clue is the final and longest one here.');
  });

  it('returns null for empty text', () => {
    expect(lightningClue('')).toBeNull();
  });
});

describe('firstLine', () => {
  it('returns the first sentence', () => {
    expect(firstLine(Q)?.text).toBe('This author wrote about a man who wakes as an insect.');
    expect(firstLine(Q)?.endWord).toBe(10);
  });

  it('cuts a single-sentence question at its first third', () => {
    const line = firstLine('one two three four five six seven eight nine');
    expect(line?.text).toBe('one two three');
    expect(line?.endWord).toBe(2);
  });

  it('returns null for empty text', () => {
    expect(firstLine('')).toBeNull();
  });
});

describe('clueAttempt', () => {
  const t = tossup(Q);
  const split = splitClues(Q);

  it('scores an early correct buzz as a power tossup event', () => {
    const { event, points, powered } = clueAttempt({
      tossup: t,
      split,
      buzzWordIndex: split.clues[0]!.endWord,
      given: 'kafka',
      directive: 'accept',
      msToAnswer: 1200,
      now: 1000,
    });
    expect(points).toBe(15);
    expect(powered).toBe(true);
    expect(event.mode).toBe('tossup');
    expect(event.totalWords).toBe(split.words.length);
    expect(event.powerWordIndex).toBe(split.powerIndex);
    expect(event.questionSnapshot?.answerSanitized).toBe('Franz Kafka');
  });

  it('negs a wrong buzz and gives zero after the whole question', () => {
    expect(
      clueAttempt({ tossup: t, split, buzzWordIndex: 3, given: 'x', directive: 'reject', msToAnswer: null, now: 1 })
        .points,
    ).toBe(-5);
    expect(
      clueAttempt({ tossup: t, split, buzzWordIndex: null, given: 'x', directive: 'reject', msToAnswer: null, now: 1 })
        .points,
    ).toBe(0);
    expect(
      clueAttempt({ tossup: t, split, buzzWordIndex: null, given: 'kafka', directive: 'accept', msToAnswer: null, now: 1 })
        .points,
    ).toBe(10);
  });
});
