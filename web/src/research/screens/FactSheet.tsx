import { useState } from 'react';
import { Sheet } from '../../ui';
import { DIFFICULTY_LABELS } from '../../types';
import { factSheet, type FactSheet } from '../analysis';
import { searchTossups } from '../qbsearch';
import {
  Empty,
  LookupView,
  Meter,
  PositionDot,
  ResearchScreen,
  SearchForm,
  useLookup,
} from '../components';

/** Answer-line search page size: enough tossups for clues to recur, small enough to stay light. */
const PAGE = 40;

export interface FactSheetResult {
  sheet: FactSheet;
  /** Tossups whose answerline mentions the query, database-wide. */
  total: number;
}

export async function lookupFactSheet(answer: string, signal: AbortSignal): Promise<FactSheetResult> {
  const res = await searchTossups(
    { q: answer, searchType: 'answer', exactPhrase: true, max: PAGE },
    { signal },
  );
  return { sheet: factSheet(res.tossups, answer), total: res.count };
}

export default function FactSheetScreen({ onExit }: { onExit(): void }) {
  const lookup = useLookup(lookupFactSheet);
  const [last, setLast] = useState('');
  const run = (v: string) => {
    setLast(v);
    lookup.run(v);
  };

  return (
    <ResearchScreen title="Fact Sheet" onExit={onExit}>
      <SearchForm
        label="Answer"
        placeholder="e.g. Hamlet, mitochondria, Louis XIV"
        busy={lookup.state.status === 'loading'}
        onSubmit={run}
      />
      <LookupView
        state={lookup.state}
        loadingLabel={`Reading tossups on ${last}`}
        onRetry={() => run(last)}
        idle={
          <Empty title="How it works">
            Type an answer. Up to {PAGE} tossups with that answer are read, and the
            phrases that keep coming back are listed with how often they appear and
            how early in the question they usually sit.
          </Empty>
        }
        done={(r) => <FactSheetView result={r} />}
      />
    </ResearchScreen>
  );
}

export function FactSheetView({ result }: { result: FactSheetResult }) {
  const { sheet, total } = result;
  if (sheet.tossups === 0) {
    return (
      <Empty title="No tossups found">
        Nothing in QB Reader has “{sheet.answer}” as its answer. Check the spelling,
        or try the shortest form of the answer (a surname, a single title).
      </Empty>
    );
  }
  const diff = sheet.difficulty === null ? null : Math.round(sheet.difficulty);
  return (
    <Sheet
      title={sheet.display}
      aside={<span className="tiny muted">{sheet.tossups} tossups read</span>}
    >
      <p className="tiny muted" style={{ margin: 0 }}>
        {total > sheet.tossups ? `${total} answerlines mention it; ` : ''}
        {diff !== null ? `typical level ${DIFFICULTY_LABELS[diff] ?? diff}` : ''}
        {sheet.years ? `, ${sheet.years[0]}–${sheet.years[1]}` : ''}
      </p>
      <p className="tiny muted" style={{ margin: 0 }}>
        Bar: how often the clue appears. Dot: where it sits in the question, early on the left.
      </p>
      {sheet.clues.length === 0 ? (
        <p className="tiny muted">
          No phrase comes up more than once in these tossups. Try a more common answer.
        </p>
      ) : (
        <ul className="research-list">
          {sheet.clues.map((c) => (
            <li key={c.phrase} className="research-item">
              <div className="research-item__head">
                <span className="research-item__title">{c.phrase}</span>
                <span className="research-item__aside">
                  {c.count} of {sheet.tossups} · {c.band}
                </span>
              </div>
              <Meter value={c.share} label={`In ${c.count} of ${sheet.tossups} tossups`} />
              <PositionDot
                position={c.meanPosition}
                label={`Usually ${Math.round(c.meanPosition * 100)}% of the way through`}
              />
              {c.example ? <p className="research-example">{c.example}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
