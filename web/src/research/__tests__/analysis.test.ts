import { describe, expect, it } from 'vitest';
import {
  PACKET_WEIGHTS,
  answerCounts,
  askedFor,
  assemblePacket,
  buzzwordCandidates,
  canonStatus,
  canonSummary,
  clusterAnswers,
  cluesForCheck,
  distinctPhrases,
  drillRegex,
  extractQuotes,
  factSheet,
  keywordsForAnswer,
  lookupPhrase,
  packetToJson,
  packetToText,
  pickDrill,
  planPacket,
  pyramidCheck,
  quotePool,
  rankBuzzwords,
  recurringPhrases,
  scoreBuzzword,
  selfMatches,
} from '../analysis';
import { hamlet, infiniteJest, mito, randomLit } from './fixtures';
import { CATEGORIES, type AttemptEvent, type Category, type Tossup } from '../../types';

function tossup(id: string, question: string, answer: string, category: Category = 'Literature'): Tossup {
  return {
    id,
    question,
    questionSanitized: question,
    answer,
    answerSanitized: answer,
    category,
    subcategory: category,
    difficulty: 3,
    setName: 'Test Set',
    setYear: 2024,
    packetNumber: 1,
    questionNumber: 1,
    source: 'qbreader',
  };
}

function event(answer: string, points: number, category: Category = 'Literature'): AttemptEvent {
  return {
    id: `${answer}-${points}-${Math.random()}`,
    at: 0,
    mode: 'tossup',
    questionId: answer,
    category,
    subcategory: category,
    difficulty: 3,
    buzzWordIndex: points > 0 ? 10 : null,
    totalWords: 100,
    powerWordIndex: null,
    givenAnswer: '',
    directive: points > 0 ? 'accept' : 'reject',
    points,
    msToAnswer: null,
    questionSnapshot: { questionSanitized: 'q', answerSanitized: answer, setName: 's' },
  };
}

describe('recurringPhrases', () => {
  it('counts phrases once per text and keeps the longest equally common form', () => {
    const rows = recurringPhrases([
      'He drank a flagon of Rhenish. Then he slept.',
      'A flagon of Rhenish was poured. The flagon of Rhenish spilled.',
      'Nothing here.',
    ]);
    const top = rows[0]!;
    expect(top.phrase).toBe('flagon of rhenish');
    expect(top.count).toBe(2);
    expect(top.share).toBeCloseTo(2 / 3);
    expect(rows.some((r) => r.phrase === 'flagon')).toBe(false);
    expect(top.example).toBe('He drank a flagon of Rhenish.');
  });

  it('never joins words across a sentence boundary', () => {
    const rows = recurringPhrases(['Ends with Tarlton. Polish pianist.', 'Ends with Tarlton. Polish pianist.']);
    expect(rows.some((r) => r.phrase.includes('tarlton polish'))).toBe(false);
  });
});

describe('factSheet', () => {
  it('reads recurring Hamlet clues from the recorded search', () => {
    const sheet = factSheet(hamlet, 'Hamlet');
    expect(sheet.tossups).toBe(5); // the Yorick tossup is not about Hamlet
    expect(sheet.display).toBe('Prince Hamlet');
    const gonzago = sheet.clues.find((c) => c.phrase === 'murder of gonzago');
    expect(gonzago?.count).toBe(3);
    const denmark = sheet.clues.find((c) => c.phrase === 'prince of denmark');
    expect(denmark?.band).toBe('late');
    expect(sheet.years).toEqual([2023, 2025]);
    // The answer's own word never shows up as a clue.
    expect(sheet.clues.some((c) => c.phrase.split(' ').includes('hamlet'))).toBe(false);
  });

  it('is empty for an answer with no tossups', () => {
    const sheet = factSheet(hamlet, 'Ophelia');
    expect(sheet.tossups).toBe(0);
    expect(sheet.clues).toEqual([]);
    expect(sheet.difficulty).toBeNull();
  });
});

describe('keyword frequency', () => {
  it('ranks the words tied to an answer', () => {
    const words = keywordsForAnswer(mito, 'mitochondria', 5);
    expect(words[0]).toMatchObject({ word: 'organelle', tossups: 5, share: 1 });
    expect(words.map((w) => w.word)).toContain('electron');
    expect(words.some((w) => w.word.startsWith('mitochondri'))).toBe(false);
  });

  it('groups a word search by answer', () => {
    const answers = answerCounts(infiniteJest);
    expect(answers).toHaveLength(5);
    expect(answers.reduce((s, a) => s + a.count, 0)).toBe(5);
    expect(answerCounts([tossup('1', 'q', 'Yorick'), tossup('2', 'q', 'Yorick [or skull]'), tossup('3', 'q', 'skull')])[0]).toMatchObject({
      answer: 'Yorick',
      count: 2,
    });
  });
});

describe('buzzwords', () => {
  it('collects late, recurring phrases as candidates', () => {
    const c = buzzwordCandidates(mito, 'mitochondria').map((p) => p.phrase);
    expect(c).toContain('powerhouse of the cell');
    expect(c).toContain('electron transport chain');
  });

  it('scores purity and support', () => {
    const shared = scoreBuzzword('infinite jest', 'Hamlet', infiniteJest, 45);
    expect(shared).toMatchObject({ sampled: 5, forTarget: 2, verdict: 'shared' });
    expect(shared.purity).toBeCloseTo(0.4);

    const pure = scoreBuzzword('x', 'Yorick', [tossup('1', 'q', 'Yorick'), tossup('2', 'q', 'Yorick')], 2);
    expect(pure.verdict).toBe('buzzword');
    const lonely = scoreBuzzword('y', 'Yorick', [tossup('1', 'q', 'Yorick')], 1);
    expect(lonely.score).toBeLessThan(pure.score);
    expect(rankBuzzwords([lonely, shared, pure])[0]!.phrase).toBe('x');
    expect(scoreBuzzword('z', 'Yorick', [], 0)).toMatchObject({ purity: 0, verdict: 'shared', score: 0 });
  });
});

describe('canon tracker', () => {
  const common = [
    { answer: 'Pablo Neruda', count: 96 },
    { answer: 'Franz Kafka', count: 84 },
    { answer: 'Sylvia Plath', count: 77 },
  ];

  it('classifies converted, missed and never heard', () => {
    const rows = canonStatus(common, [
      event('Pablo <b>Neruda</b> [or Ricardo Reyes]'.replace(/<[^>]+>/g, ''), 10),
      event('Pablo Neruda', 0),
      event('Franz Kafka', -5),
      event('Sylvia Plath', 10, 'History'), // other category: ignored
    ], 'Literature');
    expect(rows.map((r) => r.status)).toEqual(['converted', 'missed', 'unheard']);
    expect(rows[0]).toMatchObject({ heard: 2, correct: 1, frequency: 96 });
    expect(canonSummary(rows)).toEqual({ converted: 1, missed: 1, unheard: 1 });
  });

  it('ignores events without an answer snapshot', () => {
    const e = event('Franz Kafka', 10);
    delete e.questionSnapshot;
    expect(canonStatus(common, [e])[1]!.status).toBe('unheard');
  });

  it('builds one escaped regex and picks a drill', () => {
    expect(drillRegex(['St. Augustine [or Augustine of Hippo]', 'Franz Kafka'])).toBe('St\\. Augustine|Franz Kafka');
    const pool = [
      tossup('1', 'q', 'Franz Kafka'),
      tossup('2', 'q', 'Franz Kafka'),
      tossup('3', 'q', 'Franz Kafka'),
      tossup('4', 'q', 'Sylvia Plath'),
    ];
    expect(pickDrill(pool, ['Franz Kafka', 'Sylvia Plath', 'Pablo Neruda'], 2).map((t) => t.id)).toEqual(['1', '2', '4']);
  });
});

describe('answer clusters', () => {
  it('finds answers sharing a clue and what separates them', () => {
    const n = clusterAnswers('Hamlet', hamlet, [{ phrase: 'infinite jest', tossups: infiniteJest }]);
    const keys = n.map((x) => x.key);
    expect(keys).toContain('yorick');
    expect(keys).not.toContain('hamlet');
    expect(keys).not.toContain('prince hamlet');
    const yorick = n.find((x) => x.key === 'yorick')!;
    expect(yorick.shared).toEqual(['infinite jest']);
    expect(yorick.onlyThem.length).toBeGreaterThan(0);
    expect(yorick.onlyTarget).toContain('murder of gonzago');
  });

  it('ranks by shared clues', () => {
    const a = tossup('a', 'red apple tree', 'Alpha');
    const b = tossup('b', 'red apple green pear', 'Beta');
    const c = tossup('c', 'green pear only', 'Beta');
    const n = clusterAnswers('Gamma', [], [
      { phrase: 'red apple', tossups: [a, b] },
      { phrase: 'green pear', tossups: [b, c] },
    ]);
    expect(n[0]!.answer).toBe('Beta');
    expect(n[0]!.shared).toEqual(['red apple', 'green pear']);
  });

  it('drops overlapping phrases', () => {
    expect(distinctPhrases(['polish pianist andre', 'pianist andre gifted', 'richard tarlton'], 3)).toEqual([
      'polish pianist andre',
      'richard tarlton',
    ]);
  });
});

describe('pyramid check', () => {
  it('picks a distinctive phrase within one clause', () => {
    expect(lookupPhrase('A clown says this character once poured a flagon of Rhenish on him.')).toBe(
      'poured a flagon of Rhenish',
    );
    expect(lookupPhrase('Polish pianist Andre Tchaikowsky gifted a prop')).toContain('Andre Tchaikowsky');
    const clues = cluesForCheck(hamlet[0]!.question);
    expect(clues).toHaveLength(5);
    expect(clues[4]!.giveaway).toBe(true);
  });

  const at = (id: string, pos: number) => {
    // A 101-word question with the clue phrase at word index `pos*100`.
    const words = Array.from({ length: 101 }, (_, i) => `w${i}`);
    words[Math.round(pos * 100)] = 'zephyr';
    return tossup(id, words.join(' '), `A${id}`);
  };

  it('flags a clue that is usually seen later than one after it', () => {
    const report = pyramidCheck([
      { text: 'c1', phrase: 'zephyr', hits: [at('a', 0.1), at('b', 0.2)], total: 2 },
      { text: 'c2', phrase: 'zephyr', hits: [at('c', 0.8), at('d', 0.9)], total: 2 }, // easy clue, early
      { text: 'c3', phrase: 'zephyr', hits: [at('e', 0.4)], total: 1 },
      { text: 'c4', phrase: 'nothing', hits: [], total: 0 },
      { text: 'For 10 points', phrase: '', hits: [], total: 0, giveaway: true },
    ]);
    expect(report.rows[0]!.median).toBeCloseTo(0.15);
    expect(report.rows[0]!.outOfOrder).toBeNull();
    expect(report.rows[1]!.outOfOrder).toEqual({ laterIndex: 2, laterMedian: 0.4 });
    expect(report.rows[1]!.band).toBe('late');
    expect(report.rows[2]!.outOfOrder).toBeNull();
    expect(report.rows[3]!.median).toBeNull();
    expect(report.flagged).toBe(1);
    expect(report.unseen).toBe(1);
  });

  it('passes a well-ordered tossup and ignores small gaps', () => {
    const report = pyramidCheck([
      { text: 'c1', phrase: 'zephyr', hits: [at('a', 0.3)], total: 1 },
      { text: 'c2', phrase: 'zephyr', hits: [at('b', 0.25)], total: 1 },
      { text: 'c3', phrase: 'zephyr', hits: [at('c', 0.8)], total: 1 },
    ]);
    expect(report.flagged).toBe(0);
  });

  it('ignores the pasted tossup itself when it is already in the database', () => {
    const self = tossup('self', 'zephyr early words here and then more zephyr', 'Self');
    expect(selfMatches([{ hits: [self] }, { hits: [self] }, { hits: [] }])).toEqual(new Set(['self']));
    const report = pyramidCheck([
      { text: 'c1', phrase: 'zephyr', hits: [self, at('a', 0.1)], total: 2 },
      { text: 'c2', phrase: 'zephyr', hits: [self, at('b', 0.9)], total: 2 },
    ]);
    expect(report.rows[0]!.positions).toEqual([0.1]);
  });
});

describe('quotations', () => {
  it('extracts fair quoted passages', () => {
    const quotes = hamlet.flatMap((t) => extractQuotes(t).map((q) => q.passage));
    expect(quotes).toContain('suffer the slings and arrows of outrageous fortune');
    // Passages with words cut out by the sanitizer are skipped.
    expect(quotes.some((q) => / [,.]/.test(q))).toBe(false);
    // A quote naming the answer would give it away.
    const t = tossup('x', 'He wrote "Call me Ishmael, said the sailor on the Pequod" in Moby-Dick.', 'Ishmael');
    expect(extractQuotes(t)).toEqual([]);
    expect(quotePool(randomLit, 4).map((q) => q.passage)).toEqual(['The horror! The horror!']);
  });

  it('reads what the giveaway asks for', () => {
    expect(askedFor('Clue one. For 10 points, name this novel by Joseph Conrad.')).toBe('novel');
    expect(askedFor('Clue. For 10 points, what author wrote it?')).toBe('author');
    expect(askedFor('Clue. For 10 points, this is what?')).toBeNull();
  });
});

describe('packet builder', () => {
  it('apportions a balanced packet that sums to the total', () => {
    const all = planPacket([...CATEGORIES], 20);
    expect(all.reduce((s, p) => s + p.count, 0)).toBe(20);
    const lit = all.find((p) => p.category === 'Literature')!.count;
    const myth = all.find((p) => p.category === 'Mythology')?.count ?? 0;
    expect(lit).toBeGreaterThan(myth);
    expect(planPacket(['Science', 'Science'], 3)).toEqual([{ category: 'Science', count: 3 }]);
    expect(planPacket([], 10)).toEqual([]);
    for (const size of [10, 20, 24]) {
      expect(planPacket(Object.keys(PACKET_WEIGHTS) as Category[], size).reduce((s, p) => s + p.count, 0)).toBe(size);
    }
  });

  it('spreads categories out and removes duplicates', () => {
    const lit = [tossup('l1', 'q', 'a'), tossup('l2', 'q', 'b'), tossup('l3', 'q', 'c')];
    const sci = [tossup('s1', 'q', 'd', 'Science'), tossup('s2', 'q', 'e', 'Science'), tossup('l1', 'q', 'a')];
    const packet = assemblePacket([
      { category: 'Literature', tossups: lit },
      { category: 'Science', tossups: sci },
    ]);
    expect(packet.map((t) => t.id)).toEqual(['l1', 's1', 'l2', 's2', 'l3']);
  });

  it('writes text and JSON with attribution', () => {
    const packet = [tossup('1', 'Name this (*) author.', 'Kafka')];
    const text = packetToText(packet, 'My packet');
    expect(text).toContain('Questions from QB Reader');
    expect(text).toContain('1. Name this (*) author.');
    expect(text).toContain('ANSWER: Kafka');
    const json = JSON.parse(packetToJson(packet, 'My packet')) as { source: string; tossups: { answer: string }[] };
    expect(json.source).toContain('QB Reader');
    expect(json.tossups[0]!.answer).toBe('Kafka');
  });
});
