import { describe, expect, it } from 'vitest';
import {
  answerKey,
  answerMatches,
  cleanQuestion,
  contentNgrams,
  contentWords,
  escapeRegex,
  giveawayOf,
  lateText,
  median,
  ngrams,
  normalize,
  phrasePosition,
  positionBand,
  primaryAnswer,
  splitClues,
  splitSentences,
  stripTags,
  tokenize,
} from '../text';
import { hamlet } from './fixtures';

describe('normalization', () => {
  it('folds case, diacritics, apostrophes and punctuation', () => {
    expect(normalize('André Tchaikowsky’s “Yorick”!')).toBe('andre tchaikowskys yorick');
    expect(tokenize('  ')).toEqual([]);
    expect(tokenize('Krebs-cycle, ATP')).toEqual(['krebs', 'cycle', 'atp']);
  });

  it('strips tags and entities', () => {
    expect(stripTags('<b><u>Hamlet</u></b>&nbsp;[or <u>Prince</u>]')).toBe('Hamlet [or Prince]');
  });

  it('drops stopwords and quizbowl boilerplate from content words', () => {
    expect(contentWords('For 10 points, name this Danish prince.')).toEqual(['danish', 'prince']);
  });

  it('cleans the power mark and pronunciation guides', () => {
    expect(cleanQuestion('Ralph Fiennes [“fines”] once (*) kissed the cristae ("KRIS-tay") here')).toBe(
      'Ralph Fiennes once kissed the cristae here',
    );
  });
});

describe('n-grams', () => {
  it('builds plain n-grams', () => {
    expect(ngrams(['a', 'b', 'c'], 2)).toEqual(['a b', 'b c']);
    expect(ngrams(['a'], 2)).toEqual([]);
  });

  it('requires content words at both ends', () => {
    const grams = contentNgrams(tokenize('a flagon of rhenish on him'), 2, 3).map((g) => g.gram);
    expect(grams).toContain('flagon of rhenish');
    expect(grams).not.toContain('of rhenish');
    expect(grams).not.toContain('rhenish on');
  });
});

describe('sentences and clues', () => {
  it('keeps initials, abbreviations and quoted questions inside one sentence', () => {
    const s = splitSentences(
      'J. R. R. Tolkien lived in St. Andrews. He asked "where be your gibes now? Your gambols?" in a play. Done.',
    );
    expect(s).toEqual([
      'J. R. R. Tolkien lived in St. Andrews.',
      'He asked "where be your gibes now? Your gambols?" in a play.',
      'Done.',
    ]);
  });

  it('splits a real tossup and tags the giveaway', () => {
    const clues = splitClues(hamlet[0]!.question);
    expect(clues.length).toBe(5);
    expect(clues.filter((c) => c.giveaway)).toHaveLength(1);
    expect(clues[clues.length - 1]!.text).toMatch(/^For 10 points/);
    expect(giveawayOf(hamlet[0]!.questionSanitized)).toMatch(/fellow of infinite jest/);
  });

  it('takes the late part after the power mark', () => {
    expect(lateText('early clue (*) late clue')).toBe(' late clue');
    expect(lateText('one two three four five six')).toBe('five six');
  });
});

describe('answers', () => {
  it('reduces an answerline to its required part', () => {
    expect(primaryAnswer('Hamlet [or The Tragedy of Hamlet, Prince of Denmark]')).toBe('Hamlet');
    expect(primaryAnswer('Prince Hamlet (the first line refers to Rosencrantz)')).toBe('Prince Hamlet');
    expect(answerKey('The Trial [or Der Prozess]')).toBe('trial');
  });

  it('matches only answerlines whose primary answer contains the query', () => {
    expect(answerMatches('Prince Hamlet', 'Hamlet')).toBe(true);
    expect(answerMatches("Yorick [or answers referring to Yorick's skull; prompt on Hamlet]", 'Hamlet')).toBe(false);
    expect(answerMatches('anything', '   ')).toBe(false);
    const forHamlet = hamlet.filter((t) => answerMatches(t.answerSanitized, 'hamlet'));
    expect(forHamlet).toHaveLength(5);
  });
});

describe('positions', () => {
  it('locates a phrase as a fraction of the text', () => {
    expect(phrasePosition('a b c d e', 'a b')).toBe(0);
    expect(phrasePosition('a b c d e', 'e')).toBe(1);
    expect(phrasePosition('a b c d e', 'c')).toBe(0.5);
    expect(phrasePosition('a b c', 'z')).toBeNull();
    expect(phrasePosition(hamlet[0]!.questionSanitized, 'fellow of infinite jest')).toBeGreaterThan(0.9);
  });

  it('bands positions and takes medians', () => {
    expect(positionBand(0.1)).toBe('early');
    expect(positionBand(0.5)).toBe('middle');
    expect(positionBand(0.7)).toBe('late');
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('escapes regex characters', () => {
    expect(escapeRegex('St. Louis (city)')).toBe('St\\. Louis \\(city\\)');
  });
});
