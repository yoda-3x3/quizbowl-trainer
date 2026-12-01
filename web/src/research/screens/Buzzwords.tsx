import { useState } from 'react';
import { Sheet } from '../../ui';
import {
  buzzwordCandidates,
  rankBuzzwords,
  scoreBuzzword,
  tossupsFor,
  type BuzzwordScore,
} from '../analysis';
import { searchTossups, sequential } from '../qbsearch';
import { Empty, LookupView, Meter, ResearchScreen, SearchForm, useLookup } from '../components';

/** Candidate phrases checked per lookup; each check is one request. */
const CHECKS = 4;
const ANSWER_PAGE = 30;
const PHRASE_PAGE = 20;

export interface BuzzwordResult {
  answer: string;
  read: number;
  scores: BuzzwordScore[];
}

export async function lookupBuzzwords(
  answer: string,
  signal: AbortSignal,
  progress: (text: string) => void = () => {},
): Promise<BuzzwordResult> {
  const res = await searchTossups(
    { q: answer, searchType: 'answer', exactPhrase: true, max: ANSWER_PAGE },
    { signal },
  );
  const read = tossupsFor(res.tossups, answer).length;
  const candidates = buzzwordCandidates(res.tossups, answer, CHECKS);
  const scores = await sequential(
    candidates,
    async (c, i) => {
      progress(`Checking “${c.phrase}” (${i + 1} of ${candidates.length})`);
      const hits = await searchTossups(
        { q: c.phrase, searchType: 'question', exactPhrase: true, max: PHRASE_PAGE },
        { signal },
      );
      return scoreBuzzword(c.phrase, answer, hits.tossups, hits.count);
    },
    signal,
  );
  return { answer, read, scores: rankBuzzwords(scores) };
}

const VERDICT: Record<BuzzwordScore['verdict'], string> = {
  buzzword: 'almost always this answer',
  strong: 'usually this answer',
  shared: 'shared with other answers',
};

export default function BuzzwordsScreen({ onExit }: { onExit(): void }) {
  const [last, setLast] = useState('');
  const lookup = useLookup(lookupBuzzwords);
  const run = (v: string) => {
    setLast(v);
    lookup.run(v);
  };
  return (
    <ResearchScreen title="Buzzwords" onExit={onExit}>
      <SearchForm
        label="Answer"
        placeholder="e.g. mitochondria, Moby-Dick"
        busy={lookup.state.status === 'loading'}
        onSubmit={run}
      />
      <LookupView
        state={lookup.state}
        loadingLabel={`Finding buzzwords for ${last}`}
        onRetry={() => run(last)}
        idle={
          <Empty title="How it works">
            Late clues and giveaways for the answer are collected, then the top {CHECKS} phrases are
            searched across all of QB Reader to see how often they point somewhere else.
          </Empty>
        }
        done={(r) => <BuzzwordView result={r} />}
      />
    </ResearchScreen>
  );
}

export function BuzzwordView({ result }: { result: BuzzwordResult }) {
  if (result.read === 0) {
    return (
      <Empty title="No tossups found">
        Nothing in QB Reader has “{result.answer}” as its answer. Try the shortest form of the answer.
      </Empty>
    );
  }
  if (result.scores.length === 0) {
    return (
      <Empty title="No repeated giveaways">
        The late clues for “{result.answer}” do not repeat across its tossups, so there is no clear buzzword.
      </Empty>
    );
  }
  return (
    <Sheet title={`Buzzwords for ${result.answer}`} aside={<span className="tiny muted">{result.read} tossups read</span>}>
      <ul className="research-list">
        {result.scores.map((s) => (
          <li key={s.phrase} className="research-item">
            <div className="research-item__head">
              <span className="research-item__title">{s.phrase}</span>
              <span className="research-item__aside">{Math.round(s.purity * 100)}%</span>
            </div>
            <Meter
              value={s.purity}
              tone={s.verdict === 'buzzword' ? 'good' : s.verdict === 'strong' ? 'gold' : 'bad'}
              label={`${s.forTarget} of ${s.sampled} sampled tossups`}
            />
            <p className="tiny muted" style={{ margin: 0 }}>
              {VERDICT[s.verdict]}: {s.forTarget} of {s.sampled} sampled ({s.totalCount} in all)
              {s.verdict === 'shared' && s.topAnswer ? `; most often ${s.topAnswer}` : ''}
            </p>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
