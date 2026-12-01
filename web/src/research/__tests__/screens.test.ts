import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import ResearchHub from '../ResearchHub';
import ResearchSection from '../ResearchSection';
import { RESEARCH_TOOLS, openResearch, pendingResearch } from '../tools';
import Home from '../../screens/Home';
import { FactSheetView } from '../screens/FactSheet';
import { KeywordView } from '../screens/KeywordFrequency';
import { BuzzwordView } from '../screens/Buzzwords';
import { CanonView } from '../screens/CanonTracker';
import { ClusterView } from '../screens/AnswerClusters';
import { PyramidView } from '../screens/PyramidCheck';
import { QuoteCard, RevealCard } from '../screens/Quotations';
import { PacketReady } from '../screens/PacketBuilder';
import {
  answerCounts,
  canonStatus,
  clusterAnswers,
  extractQuotes,
  factSheet,
  keywordsForAnswer,
  pyramidCheck,
  scoreBuzzword,
} from '../analysis';
import { hamlet, infiniteJest, mito } from './fixtures';

const noop = () => {};
const html = (el: ReturnType<typeof createElement>) =>
  renderToString(el).replace(/<!-- -->/g, '').replace(/&quot;/g, '"').replace(/&#x27;/g, "'");

describe('Practice home', () => {
  it('lists every research tool with attribution', () => {
    const out = html(createElement(Home, { onStart: noop, onOpenSettings: noop }));
    expect(out).toContain('Research');
    for (const t of RESEARCH_TOOLS) expect(out).toContain(t.title);
    expect(out).toContain('Questions from QB Reader');
  });

  it('remembers which tool to open', () => {
    expect(html(createElement(ResearchSection, { onOpen: noop }))).toContain('Pyramid Check');
    openResearch('quotations');
    expect(pendingResearch()).toBe('quotations');
    openResearch('fact-sheet');
  });
});

describe('each tool screen renders its idle state with attribution', () => {
  for (const t of RESEARCH_TOOLS) {
    it(t.title, () => {
      const out = html(createElement(ResearchHub, { onExit: noop, tool: t.id }));
      expect(out).toContain(`<h1 class="topbar__title">${t.title}</h1>`);
      expect(out).toContain('Questions from QB Reader');
    });
  }
});

describe('result views', () => {
  it('Fact Sheet', () => {
    const out = html(createElement(FactSheetView, { result: { sheet: factSheet(hamlet, 'Hamlet'), total: 66 } }));
    expect(out).toContain('Prince Hamlet');
    expect(out).toContain('murder of gonzago');
    expect(html(createElement(FactSheetView, { result: { sheet: factSheet([], 'Zzz'), total: 0 } }))).toContain('No tossups found');
  });

  it('Keyword Frequency, both directions', () => {
    const words = html(
      createElement(KeywordView, { result: { mode: 'answer', query: 'mitochondria', read: 5, words: keywordsForAnswer(mito, 'mitochondria') } }),
    );
    expect(words).toContain('organelle');
    const answers = html(
      createElement(KeywordView, { result: { mode: 'word', query: 'infinite jest', read: 5, total: 45, answers: answerCounts(infiniteJest) } }),
    );
    expect(answers).toContain('Yorick');
    expect(answers).toContain('5 of 45 read');
  });

  it('Buzzwords', () => {
    const out = html(
      createElement(BuzzwordView, {
        result: { answer: 'Hamlet', read: 5, scores: [scoreBuzzword('infinite jest', 'Hamlet', infiniteJest, 45)] },
      }),
    );
    expect(out).toContain('shared with other answers');
    expect(html(createElement(BuzzwordView, { result: { answer: 'X', read: 3, scores: [] } }))).toContain('No repeated giveaways');
  });

  it('Canon Tracker', () => {
    const rows = canonStatus([{ answer: 'Franz Kafka', count: 84 }, { answer: 'Sylvia Plath', count: 77 }], []);
    const out = html(createElement(CanonView, { result: { category: 'Literature', rows }, filter: 'all', onFilter: noop, onDrill: noop }));
    expect(out).toContain('Franz Kafka');
    expect(out).toContain('Never heard');
    expect(out).toContain('Drill 2');
  });

  it('Answer Clusters', () => {
    const neighbors = clusterAnswers('Hamlet', hamlet, [{ phrase: 'infinite jest', tossups: infiniteJest }]);
    const out = html(
      createElement(ClusterView, { result: { answer: 'Hamlet', display: 'Prince Hamlet', read: 5, phrases: ['infinite jest'], neighbors } }),
    );
    expect(out).toContain('Yorick');
    expect(out).toContain('only Prince Hamlet');
  });

  it('Pyramid Check', () => {
    const report = pyramidCheck([
      { text: 'Hard clue.', phrase: 'flagon of rhenish', hits: hamlet, total: 6 },
      { text: 'Unknown clue.', phrase: 'nothing', hits: [], total: 0 },
    ]);
    const out = html(createElement(PyramidView, { report }));
    expect(out).toContain('Clue 1');
    expect(out).toContain('Not found elsewhere');
  });

  it('Quotations', () => {
    const prompt = extractQuotes(hamlet[1]!)[0]!;
    expect(html(createElement(QuoteCard, { prompt }))).toContain(prompt.passage);
    const reveal = html(createElement(RevealCard, { prompt, given: 'Macbeth', directive: 'reject', onNext: noop }));
    expect(reveal).toContain('Not quite');
    expect(reveal).toContain('Macbeth');
  });

  it('Packet Builder', () => {
    const out = html(
      createElement(PacketReady, {
        packet: { tossups: hamlet.slice(0, 3), short: [{ category: 'Science', wanted: 4, got: 1 }] },
        onPlay: noop,
        onDownloadText: noop,
        onDownloadJson: noop,
        onRebuild: noop,
      }),
    );
    expect(out).toContain('Play packet');
    expect(out).toContain('Download .txt');
    expect(out).toContain('Science 1/4');
    expect(html(createElement(PacketReady, { packet: { tossups: [], short: [] }, onPlay: noop, onDownloadText: noop, onDownloadJson: noop, onRebuild: noop }))).toContain(
      'Nothing came back',
    );
  });
});
