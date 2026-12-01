import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEPTH_BUCKETS,
  addDepth,
  emptyDepth,
  readBest,
  readDepth,
  readFirstLines,
  recordBest,
  recordDepth,
  recordFirstLine,
} from '../records';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe('with storage', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the highest score as the personal best', () => {
    expect(readBest('lightning')).toBe(0);
    expect(recordBest('lightning', 5)).toEqual({ best: 5, isNew: true });
    expect(recordBest('lightning', 3)).toEqual({ best: 5, isNew: false });
    expect(recordBest('lightning', 5)).toEqual({ best: 5, isNew: false });
    expect(recordBest('lightning', 8)).toEqual({ best: 8, isNew: true });
    expect(readBest('lightning')).toBe(8);
    expect(readBest('fastcalc')).toBe(0);
  });

  it('tallies First Lines accuracy', () => {
    recordFirstLine(true);
    recordFirstLine(false);
    expect(readFirstLines()).toEqual({ attempts: 2, correct: 1 });
  });

  it('records Coach depth by clue and caps the last bucket', () => {
    recordDepth(1, true);
    recordDepth(1, false);
    recordDepth(99, true);
    recordDepth(null, true);
    const d = readDepth();
    expect(d.byClue[0]).toEqual({ attempts: 2, correct: 1 });
    expect(d.byClue[DEPTH_BUCKETS - 1]).toEqual({ attempts: 1, correct: 1 });
    expect(d.giveaway).toEqual({ attempts: 1, correct: 1 });
  });

  it('survives garbage in storage', () => {
    localStorage.setItem('qbt.practice.best.lightning', '"lots"');
    localStorage.setItem('qbt.practice.coachDepth', '{not json');
    localStorage.setItem('qbt.practice.firstLines', '{"attempts":2,"correct":9}');
    expect(readBest('lightning')).toBe(0);
    expect(readDepth()).toEqual(emptyDepth());
    expect(readFirstLines()).toEqual({ attempts: 2, correct: 2 });
  });
});

describe('without storage', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('never throws', () => {
    expect(readBest('fastcalc')).toBe(0);
    expect(recordBest('fastcalc', 4)).toEqual({ best: 4, isNew: true });
    expect(recordFirstLine(true)).toEqual({ attempts: 1, correct: 1 });
    expect(readDepth()).toEqual(emptyDepth());
  });
});

describe('addDepth', () => {
  it('does not mutate its input', () => {
    const d = emptyDepth();
    const next = addDepth(d, 2, true);
    expect(d.byClue[1]).toEqual({ attempts: 0, correct: 0 });
    expect(next.byClue[1]).toEqual({ attempts: 1, correct: 1 });
  });

  it('clamps clue 0 and below into the first bucket', () => {
    expect(addDepth(emptyDepth(), 0, false).byClue[0]).toEqual({ attempts: 1, correct: 0 });
  });
});
