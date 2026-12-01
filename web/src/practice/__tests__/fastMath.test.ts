import { describe, expect, it } from 'vitest';
import {
  PROBLEM_KINDS,
  checkNumeric,
  createRng,
  generateProblem,
  generateProblems,
  parseNumeric,
} from '../fastMath';
import { secondsLeft } from '../round';

describe('createRng', () => {
  it('is deterministic per seed and stays in [0, 1)', () => {
    const a = createRng(42);
    const b = createRng(42);
    for (let i = 0; i < 1000; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('differs across seeds', () => {
    expect(createRng(1)()).not.toBe(createRng(2)());
  });
});

describe('generateProblems', () => {
  it('reproduces a round from its seed', () => {
    expect(generateProblems(7, 30)).toEqual(generateProblems(7, 30));
  });

  it('never repeats a prompt back to back', () => {
    const ps = generateProblems(99, 200);
    for (let i = 1; i < ps.length; i++) expect(ps[i]!.prompt).not.toBe(ps[i - 1]!.prompt);
  });

  it('covers every kind', () => {
    const kinds = new Set(generateProblems(3, 300).map((p) => p.kind));
    expect([...kinds].sort()).toEqual([...PROBLEM_KINDS].sort());
  });
});

describe('every generator', () => {
  for (const kind of PROBLEM_KINDS) {
    it(`${kind}: non-negative answers with at most two decimals`, () => {
      const rng = createRng(1234);
      for (let i = 0; i < 500; i++) {
        const p = generateProblem(rng, kind);
        expect(p.kind).toBe(kind);
        expect(p.answer).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(p.answer)).toBe(true);
        expect(Math.abs(p.answer * 100 - Math.round(p.answer * 100))).toBeLessThan(1e-6);
        expect(p.prompt.length).toBeGreaterThan(0);
      }
    });
  }

  it('computes the right answers', () => {
    const rng = createRng(5);
    for (let i = 0; i < 300; i++) {
      const p = generateProblem(rng);
      let m: RegExpExecArray | null;
      if ((m = /^(\d+) × (\d+)$/.exec(p.prompt))) {
        expect(p.answer).toBe(Number(m[1]) * Number(m[2]));
      } else if ((m = /^(\d+) ÷ (\d+)$/.exec(p.prompt))) {
        expect(p.answer).toBe(Number(m[1]) / Number(m[2]));
      } else if ((m = /^([\d.]+)% of (\d+)$/.exec(p.prompt))) {
        expect(p.answer).toBeCloseTo((Number(m[1]) * Number(m[2])) / 100, 9);
        expect(Number.isInteger(p.answer)).toBe(true);
      } else if ((m = /^mean of (.+)$/.exec(p.prompt))) {
        const xs = m[1]!.split(', ').map(Number);
        expect(p.answer).toBe(xs.reduce((a, x) => a + x, 0) / xs.length);
      } else if ((m = /^slope .*\((-?\d+), (-?\d+)\) and \((-?\d+), (-?\d+)\)$/.exec(p.prompt))) {
        const [x1, y1, x2, y2] = m.slice(1).map(Number) as [number, number, number, number];
        expect(p.answer).toBeCloseTo((y2 - y1) / (x2 - x1), 9);
      }
    }
  });

  it('gets the polygon angles right', () => {
    const rng = createRng(11);
    for (let i = 0; i < 200; i++) {
      const p = generateProblem(rng, 'angle');
      if (p.prompt.includes('regular hexagon') && p.prompt.includes('interior')) expect(p.answer).toBe(120);
      if (p.prompt.includes('regular octagon') && p.prompt.includes('exterior')) expect(p.answer).toBe(45);
      if (p.prompt === 'sum of the interior angles of a pentagon') expect(p.answer).toBe(540);
      expect(p.unit).toBe('degrees');
    }
  });
});

describe('parseNumeric / checkNumeric', () => {
  it('reads plain, grouped, decimal, fraction and unit-suffixed input', () => {
    expect(parseNumeric('42')).toBe(42);
    expect(parseNumeric(' 1,200 ')).toBe(1200);
    expect(parseNumeric('2.5')).toBe(2.5);
    expect(parseNumeric('.75')).toBe(0.75);
    expect(parseNumeric('3/4')).toBe(0.75);
    expect(parseNumeric('-3')).toBe(-3);
    expect(parseNumeric('135°')).toBe(135);
    expect(parseNumeric('25 cm')).toBe(25);
    expect(parseNumeric('77 °F')).toBe(77);
  });

  it('rejects non-numbers', () => {
    expect(parseNumeric('')).toBeNull();
    expect(parseNumeric('abc')).toBeNull();
    expect(parseNumeric('1/0')).toBeNull();
    expect(parseNumeric('1.2.3')).toBeNull();
  });

  it('accepts equal values, rejects others', () => {
    expect(checkNumeric('0.1', 0.1)).toBe(true);
    expect(checkNumeric('1/10', 0.1)).toBe(true);
    expect(checkNumeric('12.70', 12.7)).toBe(true);
    expect(checkNumeric('12.8', 12.7)).toBe(false);
    expect(checkNumeric('', 0)).toBe(false);
  });
});

describe('secondsLeft', () => {
  it('rounds up and floors at zero', () => {
    expect(secondsLeft(60_000, 0)).toBe(60);
    expect(secondsLeft(60_000, 59_001)).toBe(1);
    expect(secondsLeft(60_000, 60_000)).toBe(0);
    expect(secondsLeft(60_000, 70_000)).toBe(0);
  });
});
