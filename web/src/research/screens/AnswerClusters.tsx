import { useState } from 'react';
import { Sheet } from '../../ui';
import { clusterAnswers, factSheet, type ClusterNeighbor } from '../analysis';
import { searchTossups, sequential } from '../qbsearch';
import { Empty, LookupView, ResearchScreen, SearchForm, useLookup } from '../components';

/** Shared-clue searches per lookup; each is one request. */
const PHRASES = 4;

export interface ClusterResult {
  answer: string;
  display: string;
  read: number;
  phrases: string[];
  neighbors: ClusterNeighbor[];
}

export async function lookupClusters(
  answer: string,
  signal: AbortSignal,
  progress: (text: string) => void = () => {},
): Promise<ClusterResult> {
  const res = await searchTossups(
    { q: answer, searchType: 'answer', exactPhrase: true, max: 30 },
    { signal },
  );
  const sheet = factSheet(res.tossups, answer, PHRASES);
  const phrases = sheet.clues.map((c) => c.phrase);
  const hits = await sequential(
    phrases,
    async (phrase, i) => {
      progress(`Searching “${phrase}” (${i + 1} of ${phrases.length})`);
      const r = await searchTossups(
        { q: phrase, searchType: 'question', exactPhrase: true, max: 20 },
        { signal },
      );
      return { phrase, tossups: r.tossups };
    },
    signal,
  );
  return {
    answer,
    display: sheet.display,
    read: sheet.tossups,
    phrases,
    neighbors: clusterAnswers(answer, res.tossups, hits),
  };
}

export default function AnswerClustersScreen({ onExit }: { onExit(): void }) {
  const [last, setLast] = useState('');
  const lookup = useLookup(lookupClusters);
  const run = (v: string) => {
    setLast(v);
    lookup.run(v);
  };
  return (
    <ResearchScreen title="Answer Clusters" onExit={onExit}>
      <SearchForm
        label="An answer you know"
        placeholder="e.g. Ulysses S. Grant, osmosis"
        busy={lookup.state.status === 'loading'}
        onSubmit={run}
      />
      <LookupView
        state={lookup.state}
        loadingLabel={`Finding answers near ${last}`}
        onRetry={() => run(last)}
        idle={
          <Empty title="How it works">
            The clues that recur for your answer are searched across QB Reader. Other answers that
            use the same clues are listed, with the clues that set each one apart.
          </Empty>
        }
        done={(r) => <ClusterView result={r} />}
      />
    </ResearchScreen>
  );
}

export function ClusterView({ result }: { result: ClusterResult }) {
  if (result.read === 0) {
    return (
      <Empty title="No tossups found">
        Nothing in QB Reader has “{result.answer}” as its answer. Try the shortest form of the answer.
      </Empty>
    );
  }
  if (result.neighbors.length === 0) {
    return (
      <Empty title="No close neighbors">
        None of the recurring clues for {result.display} turned up under another answer
        {result.phrases.length > 0 ? ` (searched: ${result.phrases.join(', ')})` : ''}.
      </Empty>
    );
  }
  return (
    <>
      <Sheet title={`Near ${result.display}`} aside={<span className="tiny muted">{result.phrases.length} clues searched</span>}>
        <p className="tiny muted" style={{ margin: 0 }}>
          Clues searched: {result.phrases.join(' · ')}
        </p>
      </Sheet>
      {result.neighbors.map((n) => (
        <Sheet key={n.key} title={n.answer} aside={<span className="tiny muted">{n.shared.length} shared</span>}>
          <p className="tiny" style={{ margin: 0 }}>
            <span className="muted">shares</span> {n.shared.join(' · ')}
          </p>
          {n.onlyThem.length > 0 ? (
            <p className="tiny" style={{ margin: 0 }}>
              <span className="muted">only {n.answer}</span> {n.onlyThem.join(' · ')}
            </p>
          ) : null}
          {n.onlyTarget.length > 0 ? (
            <p className="tiny" style={{ margin: 0 }}>
              <span className="muted">only {result.display}</span> {n.onlyTarget.join(' · ')}
            </p>
          ) : null}
        </Sheet>
      ))}
    </>
  );
}
