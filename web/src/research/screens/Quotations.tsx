import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { judge } from '../../engine/judge';
import { Button, PillRow, Sheet, StatPill, TextInput, filtersFrom, useSettings } from '../../ui';
import type { Directive } from '../../types';
import { askedFor, quotePool, type QuotePrompt } from '../analysis';
import { friendlyMessage, randomTossups } from '../qbsearch';
import { Empty, ErrorState, Loading, ResearchScreen } from '../components';

/** Literature tossups drawn per batch; about one in four has a usable quote. */
const BATCH = 30;

export async function loadQuotes(difficulties: number[], signal?: AbortSignal): Promise<QuotePrompt[]> {
  const tossups = await randomTossups(
    { categories: ['Literature'], difficulties, number: BATCH, standardOnly: true },
    signal ? { signal } : {},
  );
  return quotePool(tossups);
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'empty' }
  | { kind: 'asking'; prompt: QuotePrompt; promptNote: string | null }
  | { kind: 'revealed'; prompt: QuotePrompt; given: string; directive: Directive | null };

export default function QuotationsScreen({ onExit }: { onExit(): void }) {
  const [settings] = useSettings();
  const difficulties = useMemo(() => filtersFrom(settings).difficulties, [settings]);
  const pool = useRef<QuotePrompt[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [given, setGiven] = useState('');
  const [score, setScore] = useState({ right: 0, seen: 0 });
  const abort = useRef<AbortController | null>(null);

  const next = useCallback(async () => {
    setGiven('');
    let prompt = pool.current.shift();
    if (!prompt) {
      setPhase({ kind: 'loading' });
      abort.current?.abort();
      const ctrl = new AbortController();
      abort.current = ctrl;
      try {
        pool.current = await loadQuotes(difficulties, ctrl.signal);
      } catch (err) {
        if (!ctrl.signal.aborted) setPhase({ kind: 'error', message: friendlyMessage(err) });
        return;
      }
      if (ctrl.signal.aborted) return;
      prompt = pool.current.shift();
    }
    setPhase(prompt ? { kind: 'asking', prompt, promptNote: null } : { kind: 'empty' });
  }, [difficulties]);

  useEffect(() => {
    void next();
    return () => abort.current?.abort();
  }, [next]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (phase.kind !== 'asking' || given.trim() === '') return;
    const j = judge(phase.prompt.tossup.answer, given, settings.strictness);
    if (j.directive === 'prompt') {
      setPhase({ ...phase, promptNote: j.directedPrompt ? `Prompt: ${j.directedPrompt}` : 'Prompt: be more specific.' });
      return;
    }
    setScore((s) => ({ right: s.right + (j.directive === 'accept' ? 1 : 0), seen: s.seen + 1 }));
    setPhase({ kind: 'revealed', prompt: phase.prompt, given, directive: j.directive });
  };

  const giveUp = () => {
    if (phase.kind !== 'asking') return;
    setScore((s) => ({ ...s, seen: s.seen + 1 }));
    setPhase({ kind: 'revealed', prompt: phase.prompt, given: '', directive: null });
  };

  return (
    <ResearchScreen title="Quotations" onExit={onExit}>
      <PillRow>
        <StatPill label="right" value={String(score.right)} tone="good" />
        <StatPill label="seen" value={String(score.seen)} />
      </PillRow>
      {phase.kind === 'loading' ? <Loading label="Finding quoted passages" /> : null}
      {phase.kind === 'error' ? <ErrorState message={phase.message} onRetry={() => void next()} /> : null}
      {phase.kind === 'empty' ? (
        <Empty title="No quotes this time">
          That batch of literature tossups had no usable quoted passages.{' '}
          <Button small onClick={() => void next()}>
            Try another batch
          </Button>
        </Empty>
      ) : null}
      {phase.kind === 'asking' || phase.kind === 'revealed' ? (
        <QuoteCard prompt={phase.prompt} />
      ) : null}
      {phase.kind === 'asking' ? (
        <Sheet>
          <form className="research-form" onSubmit={submit}>
            <label className="field__label" htmlFor="quote-answer">
              <span>{answerLabel(phase.prompt)}</span>
            </label>
            <div className="research-form__row">
              <TextInput
                id="quote-answer"
                value={given}
                autoComplete="off"
                autoFocus
                onChange={(e) => setGiven(e.target.value)}
              />
              <Button type="submit" variant="primary" disabled={given.trim() === ''}>
                Answer
              </Button>
            </div>
            {phase.promptNote ? <div className="banner banner--prompt">{phase.promptNote}</div> : null}
            <Button variant="ghost" small onClick={giveUp}>
              I don't know
            </Button>
          </form>
        </Sheet>
      ) : null}
      {phase.kind === 'revealed' ? (
        <RevealCard prompt={phase.prompt} given={phase.given} directive={phase.directive} onNext={() => void next()} />
      ) : null}
    </ResearchScreen>
  );
}

function answerLabel(p: QuotePrompt): string {
  const what = askedFor(p.tossup.questionSanitized);
  return what ? `Name the ${what}` : 'Name the work or author';
}

export function QuoteCard({ prompt }: { prompt: QuotePrompt }) {
  return (
    <Sheet title="Who wrote this, or where is it from?" aside={<span className="tiny muted">{prompt.tossup.subcategory}</span>}>
      <blockquote className="research-quote" style={{ margin: 0 }}>
        “{prompt.passage}”
      </blockquote>
    </Sheet>
  );
}

export function RevealCard({
  prompt,
  given,
  directive,
  onNext,
}: {
  prompt: QuotePrompt;
  given: string;
  directive: Directive | null;
  onNext(): void;
}) {
  const right = directive === 'accept';
  return (
    <Sheet title={right ? 'Correct' : given ? 'Not quite' : 'Answer'}>
      <div className={`banner ${right ? 'banner--good' : 'banner--bad'}`}>
        {given ? (
          <>
            You said <strong>{given}</strong>.{' '}
          </>
        ) : null}
        The answer is <strong>{prompt.tossup.answerSanitized}</strong>.
      </div>
      <p className="research-example">{prompt.tossup.questionSanitized.replace(/\(\*\)\s*/g, '')}</p>
      <p className="tiny muted" style={{ margin: 0 }}>
        {prompt.tossup.setName}
      </p>
      <Button variant="primary" block onClick={onNext}>
        Next quote
      </Button>
    </Sheet>
  );
}
