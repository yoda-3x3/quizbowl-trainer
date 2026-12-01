import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import Lightning from '../../screens/Lightning';
import FirstLines from '../../screens/FirstLines';
import Coach from '../../screens/Coach';
import FastCalc from '../../screens/FastCalc';
import Home from '../../screens/Home';
import { buzzPoint } from '../attempt';
import { splitClues } from '../clues';

const noop = () => {};

describe('practice mode screens render', () => {
  it('Lightning opens on its start card', () => {
    const html = renderToString(createElement(Lightning, { onExit: noop }));
    expect(html).toContain('Lightning');
    expect(html).toContain('60 seconds of giveaways');
    expect(html).toContain('Start');
  });

  it('Fast Calculations opens on its start card', () => {
    const html = renderToString(createElement(FastCalc, { onExit: noop }));
    expect(html).toContain('Fast Calculations');
    expect(html).toContain('60 seconds of quick math');
  });

  it('First Lines shows the loader and its accuracy line', () => {
    const html = renderToString(createElement(FirstLines, { onExit: noop }));
    expect(html).toContain('First Lines');
    expect(html).toContain('this session');
  });

  it('Coach Mode shows the buzzer, next-clue control and depth table', () => {
    const html = renderToString(createElement(Coach, { onExit: noop }));
    expect(html).toContain('Coach Mode');
    expect(html).toContain('BUZZ');
    expect(html).toContain('Next clue');
    expect(html).toContain('Buzz depth');
  });

  it('Practice home lists the four new modes', () => {
    const html = renderToString(createElement(Home, { onStart: noop, onOpenSettings: noop }));
    for (const title of ['Lightning', 'First Lines', 'Coach Mode', 'Fast Calculations']) {
      expect(html).toContain(title);
    }
  });
});

describe('buzzPoint', () => {
  const split = splitClues(
    'This is the first clue of the question. Here comes the second clue now. For 10 points, name this final answer.',
  );

  it('maps a buzz to the clue number and its last word', () => {
    expect(buzzPoint(split, 1)).toEqual({ clue: 1, buzzWordIndex: split.clues[0]!.endWord });
    expect(buzzPoint(split, 2)).toEqual({ clue: 2, buzzWordIndex: split.clues[1]!.endWord });
  });

  it('treats a buzz after every clue as an answer at the end', () => {
    expect(buzzPoint(split, 3)).toEqual({ clue: null, buzzWordIndex: null });
    expect(buzzPoint(split, 9)).toEqual({ clue: null, buzzWordIndex: null });
  });
});
