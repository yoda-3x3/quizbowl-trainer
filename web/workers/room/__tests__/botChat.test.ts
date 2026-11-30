import { describe, expect, it } from 'vitest';
import {
  BOT_LINE_MAX,
  BOT_LINES,
  BOT_MOMENTS,
  botPersona,
  botStyle,
  pickBotLine,
  type BotPersona,
} from '../botChat';
import { filterMessage } from '../chatFilter';

const PERSONAS: BotPersona[] = ['burn', 'friendly'];
const allLines = PERSONAS.flatMap((p) => BOT_MOMENTS.flatMap((m) => BOT_LINES[p][m]));

/** Deterministic PRNG for tests. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const idFor = (persona: BotPersona) => {
  for (let id = 1; ; id++) if (botPersona(id) === persona) return id;
};

describe('BOT_LINES', () => {
  it('has every (persona, moment) cell with at least 8 lines and ~200 total', () => {
    for (const p of PERSONAS) {
      for (const m of BOT_MOMENTS) expect(BOT_LINES[p][m].length, `${p}/${m}`).toBeGreaterThanOrEqual(8);
    }
    expect(allLines.length).toBeGreaterThanOrEqual(180);
  });

  it('every line passes filterMessage unchanged', () => {
    for (const line of allLines) expect(filterMessage(line), line).toEqual({ ok: true, body: line });
  });

  it('every line is at most 120 chars and has no stray whitespace', () => {
    for (const line of allLines) {
      expect(line.length, line).toBeLessThanOrEqual(BOT_LINE_MAX);
      expect(line, line).toBe(line.trim());
    }
  });

  it('has no duplicates (case-insensitive)', () => {
    const seen = new Set<string>();
    for (const line of allLines) {
      const k = line.toLowerCase();
      expect(seen.has(k), line).toBe(false);
      seen.add(k);
    }
  });

  it('only uses the {opp} and {cat} placeholders, and lobby lines use none', () => {
    for (const line of allLines) {
      for (const ph of line.match(/\{[^}]*\}/g) ?? []) expect(['{opp}', '{cat}']).toContain(ph);
    }
    for (const p of PERSONAS) for (const line of BOT_LINES[p].lobby) expect(line).not.toMatch(/\{/);
  });

  it('every cell has lines that need no context', () => {
    for (const p of PERSONAS) {
      for (const m of BOT_MOMENTS) {
        expect(BOT_LINES[p][m].filter((l) => !l.includes('{')).length, `${p}/${m}`).toBeGreaterThanOrEqual(6);
      }
    }
  });
});

describe('botPersona', () => {
  it('is deterministic', () => {
    for (let id = 1; id <= 200; id++) expect(botPersona(id)).toBe(botPersona(id));
  });

  it('splits roughly 50/50 across ids 1..500', () => {
    let burn = 0;
    for (let id = 1; id <= 500; id++) if (botPersona(id) === 'burn') burn++;
    expect(burn / 500).toBeGreaterThanOrEqual(0.4);
    expect(burn / 500).toBeLessThanOrEqual(0.6);
  });

  it('gives bots different styles', () => {
    const styles = new Set<string>();
    for (let id = 1; id <= 126; id++) styles.add(JSON.stringify(botStyle(id)));
    expect(styles.size).toBeGreaterThanOrEqual(4);
    expect(botStyle(42)).toEqual(botStyle(42));
  });
});

describe('pickBotLine', () => {
  it('fills placeholders and never leaves one behind', () => {
    const rnd = seeded(7);
    for (let id = 1; id <= 60; id++) {
      for (const m of BOT_MOMENTS) {
        for (let k = 0; k < 20; k++) {
          const line = pickBotLine(id, m, rnd, { opponent: 'Zed_Player', category: 'Fine Arts' });
          expect(line).not.toBeNull();
          expect(line!).not.toMatch(/\{(opp|cat)\}/);
          expect(line!.length).toBeLessThanOrEqual(BOT_LINE_MAX);
          expect(filterMessage(line!)).toEqual({ ok: true, body: line });
        }
      }
    }
  });

  it('keeps the opponent name as typed and lowercases the category', () => {
    const id = idFor('friendly');
    const tmpl = BOT_LINES.friendly.opp_power.find((l) => l.includes('{opp}'))!;
    const idx = BOT_LINES.friendly.opp_power.indexOf(tmpl);
    const n = BOT_LINES.friendly.opp_power.length;
    const line = pickBotLine(id, 'opp_power', () => (idx + 0.5) / n, { opponent: 'Zed_Player', category: 'X' });
    expect(line).toContain('Zed_Player');

    const catLines = new Set<string>();
    const rnd = seeded(3);
    for (let k = 0; k < 200; k++) catLines.add(pickBotLine(id, 'opp_power', rnd, { category: 'Fine Arts' })!);
    expect([...catLines].some((l) => l.includes('fine arts'))).toBe(true);
    expect([...catLines].some((l) => l.includes('Fine Arts'))).toBe(false);
  });

  it('skips lines whose placeholders cannot be filled', () => {
    const rnd = seeded(11);
    for (let id = 1; id <= 40; id++) {
      for (const m of BOT_MOMENTS) {
        for (let k = 0; k < 30; k++) {
          const line = pickBotLine(id, m, rnd);
          expect(line).not.toBeNull();
          expect(line!).not.toMatch(/\{|\}/);
          // No dangling gap where a placeholder was dropped.
          expect(line!).not.toMatch(/ {2}| ,|^ | $/);
        }
      }
    }
  });

  it('skips a line that would run past the max length', () => {
    const id = idFor('burn');
    const long = 'x'.repeat(BOT_LINE_MAX);
    const rnd = seeded(5);
    for (let k = 0; k < 100; k++) {
      const line = pickBotLine(id, 'match_start', rnd, { opponent: long })!;
      expect(line).not.toContain(long);
    }
  });

  it('uses the persona bank and is stable for a given random value', () => {
    for (const p of PERSONAS) {
      const id = idFor(p);
      const a = pickBotLine(id, 'lobby', () => 0.3);
      expect(a).toBe(pickBotLine(id, 'lobby', () => 0.3));
      const norm = (s: string) => s.toLowerCase().replace(/'/g, '').replace(/[.!]+$/, '');
      expect(BOT_LINES[p].lobby.map(norm)).toContain(norm(a!));
    }
  });

  it('handles random() returning values near 1', () => {
    expect(pickBotLine(1, 'win', () => 0.9999999999)).not.toBeNull();
  });
});
