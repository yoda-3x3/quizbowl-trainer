import { describe, expect, it } from 'vitest';
import { clueIndexAt, missedClueCards, splitClues } from '../clues';
import {
  INTERVAL_DAYS,
  asSrState,
  buildDeck,
  cardsFromClueCards,
  cardsFromTossups,
  frontClue,
  review,
  type SrState,
} from '../flashcards';
import {
  FOLDER_MAX_QUESTIONS,
  addToFolder,
  answerDisplay,
  answerKey,
  asFolder,
  asNote,
  cleanFolderName,
  cleanNote,
  folderList,
  folderTossups,
  newFolder,
  removeFromFolder,
  renameFolder,
  slimTossup,
  type FolderQuestion,
} from '../notes';
import {
  allocate,
  asPrepPlan,
  asWeeklyPlan,
  categoryAccuracy,
  cleanMix,
  daysLeftInWeek,
  daysUntil,
  pickCategory,
  prepMix,
  prepToday,
  weekProgress,
  weekStart,
  whatsLeftMix,
} from '../plans';
import { buzzTracker, gapFinder, negCheck, normalizeGiven } from '../trackers';
import type { Tossup } from '../../types';
import { Q, ev } from './fixtures';

const DAY = 24 * 60 * 60 * 1000;
// Wednesday 2027-01-13 12:00 UTC.
const NOW = Date.parse('2027-01-13T12:00:00Z');

describe('splitClues', () => {
  it('splits on sentence ends with word ranges that match the reader', () => {
    const clues = splitClues(Q);
    expect(clues).toHaveLength(3);
    expect(clues[0]).toMatchObject({ start: 0, end: 10 });
    expect(clues[1]!.text.startsWith('She described')).toBe(true);
    expect(clues[2]!.text).toContain('Amherst');
    expect(clues[2]!.text).not.toContain('(*)');
  });

  it('does not split on abbreviations or initials', () => {
    const clues = splitClues('This man met Dr. Watson and J. Smith in St. Louis. Name him.');
    expect(clues.map((c) => c.text)).toEqual(['This man met Dr. Watson and J. Smith in St. Louis.', 'Name him.']);
  });

  it('clueIndexAt clamps past the end', () => {
    const clues = splitClues(Q);
    expect(clueIndexAt(clues, 0)).toBe(0);
    expect(clueIndexAt(clues, 15)).toBe(1);
    expect(clueIndexAt(clues, 999)).toBe(2);
    expect(clueIndexAt([], 3)).toBe(-1);
  });
});

describe('missedClueCards', () => {
  it('cards a neg on the clue being read at the buzz', () => {
    const [card] = missedClueCards([ev({ questionId: 'a', directive: 'reject', points: -5, buzzWordIndex: 14, givenAnswer: 'plath' })]);
    expect(card).toMatchObject({ kind: 'neg', clueIndex: 1, clueCount: 3, givenAnswer: 'plath' });
    expect(card!.clue).toContain('slant of light');
  });

  it('cards a miss on the last clue before the giveaway', () => {
    const [card] = missedClueCards([ev({ questionId: 'b', directive: 'reject', points: 0, buzzWordIndex: null })]);
    expect(card).toMatchObject({ kind: 'miss', clueIndex: 1 });
  });

  it('cards a late correct buzz on the clue before the one that got it', () => {
    const [card] = missedClueCards([ev({ questionId: 'c', buzzWordIndex: 36, totalWords: 39, powerWordIndex: 27 })]);
    expect(card).toMatchObject({ kind: 'late', clueIndex: 1 });
  });

  it('skips early correct buzzes, powers and a question since answered well', () => {
    const cards = missedClueCards([
      ev({ questionId: 'd', buzzWordIndex: 5 }),
      ev({ questionId: 'e', buzzWordIndex: 36, totalWords: 39, powerWordIndex: 37 }),
      ev({ questionId: 'f', directive: 'reject', points: -5, at: 100 }),
      ev({ questionId: 'f', buzzWordIndex: 4, at: 200 }),
      ev({ questionId: 'g', mode: 'bonus', directive: 'reject', points: 0 }),
      ev({ questionId: 'h', directive: 'reject', points: -5, questionSnapshot: undefined as never }),
    ]);
    expect(cards.map((c) => c.questionId)).toEqual([]);
  });

  it('is newest first and capped', () => {
    const cards = missedClueCards(
      [1, 2, 3].map((i) => ev({ questionId: `n${i}`, at: i, directive: 'reject', points: 0, buzzWordIndex: null })),
      { limit: 2 },
    );
    expect(cards.map((c) => c.questionId)).toEqual(['n3', 'n2']);
  });
});

describe('flashcards', () => {
  it('climbs boxes on good/easy, resets on again, holds on hard', () => {
    const s1 = review(undefined, 'good', 0);
    expect(s1).toMatchObject({ box: 1, due: INTERVAL_DAYS[1] * DAY, reps: 1, lapses: 0 });
    const s2 = review(s1, 'easy', 0);
    expect(s2.box).toBe(3);
    expect(s2.due).toBe(INTERVAL_DAYS[3] * DAY);
    const s3 = review(s2, 'hard', 0);
    expect(s3.box).toBe(3);
    expect(s3.due).toBe(Math.round(INTERVAL_DAYS[3] / 2) * DAY);
    const s4 = review(s3, 'again', 0);
    expect(s4).toMatchObject({ box: 0, lapses: 1, reps: 4 });
    expect(s4.due).toBeLessThan(DAY);
    let s: SrState | undefined;
    for (let i = 0; i < 10; i++) s = review(s, 'easy', 0);
    expect(s!.box).toBe(5);
  });

  it('shows harder clues as the box rises; fixed fronts stay put', () => {
    const t = { id: 't1', questionSanitized: Q, answerSanitized: 'Dickinson', category: 'Literature' as const };
    const [card] = cardsFromTossups([t], 'starred');
    expect(card!.id).toBe('s:t1');
    expect(frontClue(card!, undefined)).toContain('Amherst');
    expect(frontClue(card!, { box: 1, due: 0, reps: 1, lapses: 0, last: 0 })).toContain('slant');
    expect(frontClue(card!, { box: 5, due: 0, reps: 1, lapses: 0, last: 0 })).toContain('fly');
    const missed = cardsFromClueCards(missedClueCards([ev({ questionId: 'm', directive: 'reject', points: 0, buzzWordIndex: null })]));
    expect(frontClue(missed[0]!, { box: 4, due: 0, reps: 0, lapses: 0, last: 0 })).toContain('slant');
  });

  it('builds a deck: due first, new capped, one card per question', () => {
    const t = (id: string) => ({ id, questionSanitized: Q, answerSanitized: 'x', category: 'Literature' as const });
    const cards = [
      ...cardsFromTossups([t('a'), t('b'), t('c'), t('d')], 'folder', 'Opera'),
      ...cardsFromTossups([t('a')], 'starred'),
    ];
    const states: Record<string, SrState> = {
      's:a': { box: 1, due: 50, reps: 1, lapses: 0, last: 0 },
      'f:b': { box: 1, due: 10, reps: 1, lapses: 0, last: 0 },
      'f:c': { box: 2, due: 500, reps: 1, lapses: 0, last: 0 },
    };
    const deck = buildDeck(cards, states, 100, { newLimit: 5 });
    expect(deck.queue.map((c) => c.id)).toEqual(['f:b', 's:a', 'f:d']);
    expect(deck).toMatchObject({ dueCount: 2, newCount: 1, total: 4, nextDue: 500 });
  });

  it('asSrState rejects junk and clamps the box', () => {
    expect(asSrState(null)).toBeUndefined();
    expect(asSrState({ box: 'x', due: 1 })).toBeUndefined();
    expect(asSrState({ box: 99, due: 5 })).toMatchObject({ box: 5, due: 5, reps: 0 });
  });
});

describe('answer notes', () => {
  it('files notes under the main answer, ignoring markup and directives', () => {
    expect(answerKey('Emily <b>Dickinson</b> [accept Dickinson]')).toBe('emily dickinson');
    expect(answerKey('Émile Zola (prompt on Zola)')).toBe('emile zola');
    expect(answerKey('mitochondria or mitochondrion')).toBe('mitochondria');
    expect(answerDisplay('Emily Dickinson [accept Dickinson]')).toBe('Emily Dickinson');
  });

  it('cleans and validates notes', () => {
    expect(cleanNote('  a\r\nb  ')).toBe('a\nb');
    expect(cleanNote('x'.repeat(2000))).toHaveLength(1000);
    expect(asNote({ text: 'hi', answer: 'A' })).toEqual({ text: 'hi', answer: 'A' });
    expect(asNote({ text: '  ' })).toBeNull();
    expect(asNote('nope')).toBeNull();
  });
});

describe('question folders', () => {
  const tossup: Tossup = {
    id: 'q1',
    question: '<b>x</b>',
    questionSanitized: Q,
    answer: '<u>Dickinson</u>',
    answerSanitized: 'Dickinson',
    category: 'Literature',
    subcategory: 'American Literature',
    difficulty: 3,
    setName: 'Set',
    setYear: 2020,
    packetNumber: 1,
    questionNumber: 2,
    source: 'qbreader',
  };

  it('adds, refuses duplicates, removes and rebuilds playable tossups', () => {
    let f = newFolder('  Opera   arias ', 1000, () => 0.5);
    expect(f.name).toBe('Opera arias');
    const q = slimTossup(tossup, 2000);
    const r = addToFolder(f, q);
    expect(r.ok).toBe(true);
    f = (r as { folder: typeof f }).folder;
    expect(addToFolder(f, q)).toEqual({ ok: false, reason: 'duplicate' });
    const [played] = folderTossups(f);
    expect(played).toMatchObject({ id: 'q1', questionSanitized: Q, answerSanitized: 'Dickinson', category: 'Literature' });
    expect(removeFromFolder(f, 'q1').questions).toEqual([]);
    expect(renameFolder(f, '   ').name).toBe('Opera arias');
    expect(renameFolder(f, 'Lieder').name).toBe('Lieder');
    expect(cleanFolderName('x'.repeat(100))).toHaveLength(60);
    expect(newFolder('', 1).name).toBe('Untitled');
  });

  it('refuses a full folder', () => {
    const f = newFolder('Big', 1);
    const many: FolderQuestion[] = Array.from({ length: FOLDER_MAX_QUESTIONS }, (_, i) => ({
      ...slimTossup(tossup, 1),
      id: `q${i}`,
      question: 'short',
    }));
    const full = { ...f, questions: many };
    expect(addToFolder(full, { ...slimTossup(tossup, 1), id: 'new' })).toEqual({ ok: false, reason: 'full' });
  });

  it('reads folders defensively, newest first', () => {
    const list = folderList({
      a: { id: 'a', name: 'A', createdAt: 1, questions: [] },
      b: { id: 'b', name: 'B', createdAt: 5, questions: [{ id: 'x', question: 'q', answer: 'a' }, { bad: true }] },
      c: 'junk',
    });
    expect(list.map((f) => f.id)).toEqual(['b', 'a']);
    expect(list[0]!.questions).toHaveLength(1);
    expect(asFolder({ id: 1 })).toBeNull();
  });
});

describe('mixes', () => {
  it('cleans, picks by weight and allocates whole counts', () => {
    const mix = [
      { category: 'Science' as const, weight: 1 },
      { category: 'History' as const, weight: 3 },
      { category: 'Literature' as const, weight: 0 },
      { category: 'History' as const, weight: 1 },
    ];
    expect(cleanMix(mix)).toEqual([
      { category: 'History', weight: 4 },
      { category: 'Science', weight: 1 },
    ]);
    expect(pickCategory(mix, 0)).toBe('History');
    expect(pickCategory(mix, 0.79)).toBe('History');
    expect(pickCategory(mix, 0.81)).toBe('Science');
    expect(pickCategory([], 0.5)).toBeNull();
    const alloc = allocate(mix, 7);
    expect(alloc.reduce((s, r) => s + r.count, 0)).toBe(7);
    expect(alloc).toEqual([
      { category: 'History', count: 6 },
      { category: 'Science', count: 1 },
    ]);
    expect(allocate(mix, 0)).toEqual([]);
  });

  it('categoryAccuracy needs a minimum sample', () => {
    const events = [ev({ category: 'Science' }), ...Array.from({ length: 5 }, () => ev({ category: 'History', directive: 'reject', points: 0 }))];
    const acc = categoryAccuracy(events);
    expect(acc.find((a) => a.category === 'Science')!.accuracy).toBeNull();
    expect(acc.find((a) => a.category === 'History')!.accuracy).toBe(0);
  });
});

describe('weekly plan', () => {
  it('weeks start on Monday UTC', () => {
    expect(new Date(weekStart(NOW)).toISOString()).toBe('2027-01-11T00:00:00.000Z');
    expect(weekStart(Date.parse('2027-01-11T00:00:00Z'))).toBe(Date.parse('2027-01-11T00:00:00Z'));
    expect(new Date(weekStart(Date.parse('2027-01-17T23:59:00Z'))).toISOString()).toBe('2027-01-11T00:00:00.000Z');
    expect(daysLeftInWeek(NOW)).toBe(5);
  });

  it('counts this week only and lists what is left', () => {
    const plan = asWeeklyPlan({ goals: { Science: 3, History: 2, Mythology: -1, Bogus: 9 } });
    expect(plan.goals).toEqual({ Science: 3, History: 2 });
    const events = [
      ev({ category: 'Science', at: NOW - DAY }),
      ev({ category: 'Science', at: NOW - 10 * DAY }),
      ev({ category: 'History', at: NOW - 1 }),
      ev({ category: 'History', at: NOW - 2 }),
      ev({ category: 'History', at: NOW - 3, mode: 'bonus' }),
    ];
    const rows = weekProgress(plan, events, NOW);
    expect(rows).toEqual([
      { category: 'History', goal: 2, done: 2, left: 0 },
      { category: 'Science', goal: 3, done: 1, left: 2 },
    ]);
    expect(whatsLeftMix(rows)).toEqual([{ category: 'Science', weight: 2 }]);
    expect(asWeeklyPlan(null).goals).toEqual({});
  });
});

describe('tournament prep', () => {
  it('counts days to the tournament', () => {
    expect(daysUntil('2027-01-13', NOW)).toBe(0);
    expect(daysUntil('2027-01-20', NOW)).toBe(7);
    expect(daysUntil('2027-01-01', NOW)).toBe(-12);
    expect(daysUntil('garbage', NOW)).toBe(-1);
  });

  it('weights weak categories up and builds today’s set', () => {
    const events = [
      ...Array.from({ length: 6 }, () => ev({ category: 'Science', directive: 'reject', points: 0, at: NOW - 1 })),
      ...Array.from({ length: 6 }, () => ev({ category: 'Literature', at: NOW - 2 * DAY })),
    ];
    const mix = prepMix(events);
    const w = (c: string) => mix.find((m) => m.category === c)!.weight;
    expect(w('Science')).toBeGreaterThan(w('Literature'));
    const plan = asPrepPlan({ date: '2027-01-20', level: 'hs-nats', perDay: 20 })!;
    const today = prepToday(plan, events, NOW);
    expect(today).toMatchObject({ daysLeft: 7, doneToday: 6, remainingToday: 14 });
    expect(today.set.reduce((s, r) => s + r.count, 0)).toBe(20);
    expect(asPrepPlan({ date: 'x' })).toBeNull();
    expect(asPrepPlan({ date: '2027-02-01', level: 'nope' })).toEqual({ date: '2027-02-01', level: 'hs', perDay: 20 });
  });
});

describe('trackers', () => {
  it('neg check: depth bands, categories and repeated wrong answers', () => {
    const neg = (p: Parameters<typeof ev>[0]) => ev({ directive: 'reject', points: -5, ...p });
    const events = [
      neg({ buzzWordIndex: 3, totalWords: 40, givenAnswer: 'Sylvia Plath', category: 'Literature' }),
      neg({ buzzWordIndex: 30, totalWords: 40, givenAnswer: 'sylvia plath!', category: 'Literature' }),
      neg({ buzzWordIndex: 39, totalWords: 40, givenAnswer: 'Bohr', category: 'Science' }),
      ev({ category: 'Science' }),
      ev({ category: 'History', directive: 'reject', points: 0, buzzWordIndex: null }),
    ];
    const r = negCheck(events);
    expect(r).toMatchObject({ tossups: 5, negs: 3 });
    expect(r.negRate).toBeCloseTo(0.6);
    expect(r.byDepth).toEqual([1, 0, 0, 1, 1]);
    expect(r.earlyShare).toBeCloseTo(1 / 3);
    expect(r.byCategory[0]).toMatchObject({ category: 'Literature', negs: 2, tossups: 2, rate: 1 });
    expect(r.repeated).toEqual([{ given: 'sylvia plath', count: 2, answers: ['Emily Dickinson'] }]);
    expect(normalizeGiven('  Émile   ZOLA. ')).toBe('emile zola');
    expect(negCheck([]).negRate).toBe(0);
  });

  it('buzz tracker: weekly mean correct-buzz position per category', () => {
    const wk = 7 * DAY;
    const events = [
      ev({ category: 'Science', at: NOW - 3 * wk, buzzWordIndex: 29, totalWords: 40 }),
      ev({ category: 'Science', at: NOW, buzzWordIndex: 9, totalWords: 40 }),
      ev({ category: 'Science', at: NOW - 1, buzzWordIndex: 19, totalWords: 40 }),
      ev({ category: 'Science', at: NOW, directive: 'reject', points: -5 }),
      ev({ category: 'History', at: NOW - 20 * wk }),
    ];
    const t = buzzTracker(events, NOW, 4);
    expect(t.weekStarts).toHaveLength(4);
    expect(t.series).toHaveLength(1);
    const s = t.series[0]!;
    expect(s.points[0]).toBeCloseTo(0.75);
    expect(s.points[1]).toBeNull();
    expect(s.points[3]).toBeCloseTo(0.375);
    expect(s.change).toBeCloseTo(-0.375);
    expect(s.samples).toBe(3);
  });

  it('gap finder: ranks categories by expected points lost in the packet', () => {
    const packet = [
      ...Array.from({ length: 4 }, () => ({ category: 'Science' as const })),
      ...Array.from({ length: 4 }, () => ({ category: 'Literature' as const })),
      { category: 'Mythology' as const },
    ];
    const events = [
      ...Array.from({ length: 5 }, () => ev({ category: 'Science', directive: 'reject', points: 0 })),
      ...Array.from({ length: 5 }, () => ev({ category: 'Literature' })),
    ];
    const g = gapFinder(packet, events);
    expect(g.total).toBe(9);
    expect(g.rows.map((r) => r.category)).toEqual(['Science', 'Mythology', 'Literature']);
    expect(g.rows[0]).toMatchObject({ count: 4, accuracy: 0, expectedLoss: 40 });
    expect(g.rows[1]).toMatchObject({ accuracy: null, expectedLoss: 5 });
    expect(g.mix).toEqual([
      { category: 'Science', weight: 40 },
      { category: 'Mythology', weight: 5 },
    ]);
  });
});
