/** Server-render smoke tests for the Learn tool screens and the reveal hook. */

import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { __resetUserData, setItem } from '../../userData';
import { ToolCards, ToolScreen, TOOLS, type ToolId } from '../tools/LearnTools';
import RevealExtras from '../components/RevealExtras';
import PracticeSet from '../components/PracticeSet';
import Learn from '../../screens/Learn';
import { newFolder, slimTossup, addToFolder } from '../notes';
import type { Tossup } from '../../types';
import { Q, ev } from './fixtures';

const noop = () => {};

const tossup: Tossup = {
  id: 'q1',
  question: Q,
  questionSanitized: Q,
  answer: 'Emily Dickinson',
  answerSanitized: 'Emily Dickinson [accept Dickinson]',
  category: 'Literature',
  subcategory: 'American Literature',
  difficulty: 3,
  setName: 'Set',
  setYear: 2020,
  packetNumber: 1,
  questionNumber: 1,
  source: 'qbreader',
};

function render(tool: ToolId, events = [] as ReturnType<typeof ev>[]) {
  return renderToString(createElement(ToolScreen, { tool, events, onExit: noop, onPlay: noop })).replace(
    /<!-- -->/g,
    '',
  );
}

beforeEach(() => {
  __resetUserData({ fetch: (async () => new Response('{}')) as typeof fetch });
});

describe('Learn tool screens', () => {
  it('every tool renders an empty state that says how to get data', () => {
    expect(render('missed')).toContain('No missed clues yet');
    expect(render('flashcards')).toContain('Loading cards');
    expect(render('notes')).toContain('No notes yet');
    expect(render('folders')).toContain('No folders yet');
    expect(render('plan')).toContain('No plan yet');
    expect(render('prep')).toContain('Got a tournament coming up?');
  });

  it('renders data when there is some', () => {
    const events = [ev({ questionId: 'a', directive: 'reject', points: -5, buzzWordIndex: 14, givenAnswer: 'plath' })];
    const missed = render('missed', events);
    expect(missed).toContain('slant of light');
    expect(missed).toContain('Replay 1 of these');

    setItem('notes', 'emily dickinson', { answer: 'Emily Dickinson', text: 'Amherst recluse' });
    expect(render('notes')).toContain('Amherst recluse');

    const r = addToFolder(newFolder('Poets', 1), slimTossup(tossup, 2));
    if (r.ok) setItem('folders', r.folder.id, r.folder);
    expect(render('folders')).toContain('Poets');

    setItem('plan', 'current', { goals: { Literature: 10 } });
    const plan = render('plan', [ev({ at: Date.now() - 1000 })]);
    expect(plan).toContain('Literature');
    expect(plan).toContain('1/10');

    setItem('prep', 'current', { date: '2999-01-01', level: 'hs-nats', perDay: 20 });
    const prep = render('prep');
    expect(prep).toContain('Start today');
    expect(prep).toContain('High school nationals');
  });

  it('tool cards list every tool with live counts', () => {
    setItem('notes', 'x', { answer: 'X', text: 'y' });
    const html = renderToString(createElement(ToolCards, { events: [], onOpen: noop }));
    for (const t of TOOLS) expect(html).toContain(t.title);
    expect(html).toContain('lt-count');
  });

  it('the Learn tab renders its tools section', () => {
    // Events load asynchronously, so the first paint is the loading line.
    expect(renderToString(createElement(Learn))).toContain('Reading your attempt log');
  });
});

describe('RevealExtras', () => {
  it('offers Add note and Save to folder with no data', () => {
    const html = renderToString(createElement(RevealExtras, { question: tossup }));
    expect(html).toContain('Add note');
    expect(html).toContain('Save to folder');
  });

  it('shows the note for this answer whatever the directive text', () => {
    setItem('notes', 'emily dickinson', { answer: 'Emily Dickinson', text: 'Because I could not stop' });
    const html = renderToString(createElement(RevealExtras, { question: tossup }));
    expect(html).toContain('Your note');
    expect(html).toContain('Because I could not stop');
    expect(html).toContain('Edit note');
  });
});

describe('PracticeSet', () => {
  it('renders the tossup reader with the set title', () => {
    const html = renderToString(
      createElement(PracticeSet, { spec: { title: 'Poets', pinned: [tossup], count: 1 }, onExit: noop }),
    );
    expect(html).toContain('Poets');
  });
});
