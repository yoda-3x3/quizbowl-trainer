import { useState } from 'react';
import { Chip, ChipRow, Sheet } from '../../ui';
import { answerCounts, keywordsForAnswer, tossupsFor, type AnswerStat, type WordStat } from '../analysis';
import { searchTossups } from '../qbsearch';
import { Empty, LookupView, Meter, ResearchScreen, SearchForm, useLookup } from '../components';

type Mode = 'answer' | 'word';
const PAGE = 40;

export type KeywordResult =
  | { mode: 'answer'; query: string; read: number; words: WordStat[] }
  | { mode: 'word'; query: string; read: number; total: number; answers: AnswerStat[] };

export async function lookupKeywords(
  args: { mode: Mode; query: string },
  signal: AbortSignal,
): Promise<KeywordResult> {
  if (args.mode === 'answer') {
    const res = await searchTossups(
      { q: args.query, searchType: 'answer', exactPhrase: true, max: PAGE },
      { signal },
    );
    return {
      mode: 'answer',
      query: args.query,
      read: tossupsFor(res.tossups, args.query).length,
      words: keywordsForAnswer(res.tossups, args.query, 25),
    };
  }
  const res = await searchTossups(
    { q: args.query, searchType: 'question', exactPhrase: true, max: PAGE },
    { signal },
  );
  return {
    mode: 'word',
    query: args.query,
    read: res.tossups.length,
    total: res.count,
    answers: answerCounts(res.tossups, 20),
  };
}

export default function KeywordFrequencyScreen({ onExit }: { onExit(): void }) {
  const [mode, setMode] = useState<Mode>('answer');
  const [last, setLast] = useState('');
  const lookup = useLookup(lookupKeywords);
  const run = (query: string, m: Mode = mode) => {
    setLast(query);
    lookup.run({ mode: m, query });
  };

  return (
    <ResearchScreen title="Keyword Frequency" onExit={onExit}>
      <SearchForm
        key={mode}
        label={mode === 'answer' ? 'Answer' : 'Word or phrase'}
        placeholder={mode === 'answer' ? 'e.g. Crime and Punishment' : 'e.g. axe, ziggurat, Brownian'}
        busy={lookup.state.status === 'loading'}
        onSubmit={(v) => run(v)}
      >
        <ChipRow>
          <Chip
            label="Answer → words"
            pressed={mode === 'answer'}
            onToggle={() => {
              setMode('answer');
              lookup.cancel();
            }}
          />
          <Chip
            label="Word → answers"
            pressed={mode === 'word'}
            onToggle={() => {
              setMode('word');
              lookup.cancel();
            }}
          />
        </ChipRow>
      </SearchForm>
      <LookupView
        state={lookup.state}
        loadingLabel={`Counting words for ${last}`}
        onRetry={() => run(last)}
        idle={
          <Empty title="How it works">
            {mode === 'answer'
              ? 'Type an answer to see the words its tossups lean on most.'
              : 'Type a word to see which answers it usually points to.'}{' '}
            Up to {PAGE} tossups are read per lookup.
          </Empty>
        }
        done={(r) => <KeywordView result={r} />}
      />
    </ResearchScreen>
  );
}

export function KeywordView({ result }: { result: KeywordResult }) {
  if (result.mode === 'answer') {
    if (result.read === 0) {
      return (
        <Empty title="No tossups found">
          Nothing in QB Reader has “{result.query}” as its answer. Try the shortest form of the answer.
        </Empty>
      );
    }
    return (
      <Sheet title={`Words for ${result.query}`} aside={<span className="tiny muted">{result.read} tossups read</span>}>
        <ul className="research-list">
          {result.words.map((w) => (
            <li key={w.word} className="research-item">
              <div className="research-item__head">
                <span className="research-item__title">{w.word}</span>
                <span className="research-item__aside">
                  {w.tossups} of {result.read} tossups · {w.occurrences}×
                </span>
              </div>
              <Meter value={w.share} />
            </li>
          ))}
        </ul>
      </Sheet>
    );
  }
  if (result.read === 0) {
    return (
      <Empty title="No tossups found">
        No tossup text contains “{result.query}” as a whole word. Check the spelling.
      </Empty>
    );
  }
  return (
    <Sheet
      title={`Answers for “${result.query}”`}
      aside={
        <span className="tiny muted">
          {result.read} of {result.total} read
        </span>
      }
    >
      <ul className="research-list">
        {result.answers.map((a) => (
          <li key={a.key} className="research-item">
            <div className="research-item__head">
              <span className="research-item__title">{a.answer}</span>
              <span className="research-item__aside">
                {a.count} of {result.read}
              </span>
            </div>
            <Meter value={a.share} />
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
