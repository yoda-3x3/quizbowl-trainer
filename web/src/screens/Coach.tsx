/**
 * Coach Mode: a tossup one clue at a time, at your own pace.
 *
 * Nothing is read on a timer. Reveal the next clue when you are ready (the
 * arrow key or C), buzz whenever you think you have it (Space), answer, then
 * see the whole question. Each answer is logged as an ordinary tossup attempt
 * buzzed at the end of the last clue shown, scored by the usual rules: a
 * wrong buzz before the last clue is a neg, an answer after every clue is
 * shown cannot neg. The depth table counts which clue you buzzed on and how
 * often you were right there, so you can see where your buzzes are safe.
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import RankLoader from '../RankLoader';
import { judge } from '../engine/judge';
import { append } from '../engine/log';
import { splitClues, type SplitQuestion } from '../practice/clues';
import { buzzPoint, clueAttempt } from '../practice/attempt';
import {
  DEPTH_BUCKETS,
  addDepth,
  emptyDepth,
  readDepth,
  recordDepth,
  type DepthStats,
} from '../practice/records';
import { useTossupStream } from '../practice/useTossupStream';
import PracticeTop, { isTyping } from '../practice/PracticeTop';
import { Button, PillRow, Sheet, StatPill, TextInput, pct, useSettings } from '../ui';
import { useLiveQuestionSignal } from '../chat/liveQuestion';
import type { Tossup } from '../types';

type Phase = 'reading' | 'buzzed' | 'resolved';

interface Current {
  tossup: Tossup;
  split: SplitQuestion;
}

interface Outcome {
  correct: boolean;
  points: number;
  powered: boolean;
}

export default function Coach({ onExit }: { onExit(): void }) {
  const [settings] = useSettings();
  const stream = useTossupStream();
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const buzzedAt = useRef(0);

  const [current, setCurrent] = useState<Current | null>(null);
  const [loading, setLoading] = useState(true);
  const [dry, setDry] = useState(false);
  const [shown, setShown] = useState(1);
  const [phase, setPhase] = useState<Phase>('reading');
  const [buzzShown, setBuzzShown] = useState<number | null>(null);
  const [given, setGiven] = useState('');
  const [prompt, setPrompt] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [session, setSession] = useState<DepthStats>(emptyDepth);
  const [lifetime, setLifetime] = useState<DepthStats>(readDepth);

  useLiveQuestionSignal(current !== null && phase !== 'resolved');

  const loadNext = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    let next: Current | null = null;
    for (let tries = 0; next === null && tries < 10; tries++) {
      const t = await stream.next();
      if (!t) break;
      const split = splitClues(t.questionSanitized);
      if (split.clues.length > 0) next = { tossup: t, split };
    }
    setLoading(false);
    setDry(next === null);
    setCurrent(next);
    setShown(1);
    setPhase('reading');
    setBuzzShown(null);
    setGiven('');
    setPrompt(null);
    setOutcome(null);
    busyRef.current = false;
  }, [stream]);

  useEffect(() => {
    void loadNext();
    // Once on mount; later questions load on demand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const total = current?.split.clues.length ?? 0;
  const allShown = shown >= total;

  const reveal = useCallback(() => {
    if (phase !== 'reading' || !current) return;
    setShown((s) => Math.min(s + 1, current.split.clues.length));
  }, [current, phase]);

  const buzz = useCallback(() => {
    if (phase !== 'reading' || !current) return;
    buzzedAt.current = performance.now();
    setBuzzShown(shown);
    setPhase('buzzed');
  }, [current, phase, shown]);

  useEffect(() => {
    if (phase === 'buzzed') inputRef.current?.focus();
  }, [phase, prompt]);

  const resolve = useCallback(
    (answer: string, correct: boolean, buzzed: boolean) => {
      if (!current) return;
      const at = buzzed ? buzzPoint(current.split, buzzShown ?? shown) : { clue: null, buzzWordIndex: null };
      const { event, points, powered } = clueAttempt({
        tossup: current.tossup,
        split: current.split,
        buzzWordIndex: at.buzzWordIndex,
        given: answer,
        directive: correct ? 'accept' : 'reject',
        msToAnswer: buzzed ? Math.round(performance.now() - buzzedAt.current) : null,
        now: Date.now(),
      });
      void append(event);
      setOutcome({ correct, points, powered });
      setPhase('resolved');
      setPrompt(null);
      if (buzzed) {
        setSession((s) => addDepth(s, at.clue, correct));
        setLifetime(recordDepth(at.clue, correct));
      }
    },
    [buzzShown, current, shown],
  );

  const onSubmit = useCallback(
    (ev: FormEvent) => {
      ev.preventDefault();
      if (phase !== 'buzzed' || !current) return;
      const answer = given.trim();
      if (!answer) return;
      const j = judge(current.tossup.answer || current.tossup.answerSanitized, answer, settings.strictness);
      if (j.directive === 'prompt') {
        setPrompt(j.directedPrompt ?? 'Be more specific');
        setGiven('');
        return;
      }
      resolve(answer, j.directive === 'accept', true);
    },
    [current, given, phase, resolve, settings.strictness],
  );

  /** Shift+Enter after a buzz: same as the Tossup screen, the buzz stands. */
  const giveUp = useCallback(() => {
    if (phase === 'buzzed') resolve('', false, true);
  }, [phase, resolve]);

  // Space buzzes, the arrow or C shows the next clue, Enter moves on,
  // N skips (unbuzzed, nothing lost) or moves on, as on the Tossup screen.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (isTyping(ev) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (phase === 'reading' && ev.code === 'Space') {
        ev.preventDefault();
        buzz();
      } else if (phase === 'reading' && (ev.key === 'ArrowRight' || ev.key === 'c' || ev.key === 'C')) {
        ev.preventDefault();
        reveal();
      } else if (phase === 'resolved' && ev.key === 'Enter') {
        ev.preventDefault();
        void loadNext();
      } else if ((ev.key === 'n' || ev.key === 'N') && current) {
        ev.preventDefault();
        if (phase === 'resolved') void loadNext();
        else if (phase === 'reading') resolve('', false, false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [buzz, current, loadNext, phase, resolve, reveal]);

  const clues = current?.split.clues ?? [];
  const visible = phase === 'resolved' ? clues.length : shown;
  const revealedUpTo = buzzShown ?? shown;

  return (
    <>
      <PracticeTop title="Coach Mode" onExit={onExit}>
        {current ? <StatPill label="clue" value={`${Math.min(shown, total)}/${total}`} /> : null}
      </PracticeTop>

      <div className="app__body">
        <div className="meta meta--fixed">
          <span>
            {current
              ? `${current.tossup.category} / ${current.tossup.subcategory}`
              : loading
                ? 'loading'
                : 'no question'}
          </span>
          <span>
            {current ? `${current.tossup.setName} / diff ${current.tossup.difficulty}` : ''}
            {stream.isOffline() ? ' / offline pack' : ''}
          </span>
        </div>

        {loading && !current ? (
          <RankLoader label="Loading questions" />
        ) : current ? (
          <p className="read read--card">
            {clues.slice(0, visible).map((c, i) => (
              <span key={c.startWord} className={i >= revealedUpTo ? 'read__rest' : undefined}>
                {i > 0 ? ' ' : ''}
                {c.text}
                {phase === 'resolved' && buzzShown !== null && i === buzzShown - 1 && buzzShown < total ? (
                  <span className="read__buzz" title="Where you buzzed">
                    (#)
                  </span>
                ) : null}
              </span>
            ))}
          </p>
        ) : null}

        <div
          className={[
            'status',
            prompt ? 'status--prompt' : phase === 'buzzed' ? 'status--buzzed' : 'muted',
          ].join(' ')}
        >
          <span role="status">{statusText(phase, allShown, prompt !== null)}</span>
          <span className="nums">{current ? `clue ${Math.min(shown, total)} of ${total}` : ''}</span>
        </div>

        <div className="tossup-outcome">
          {prompt ? (
            <div className="banner banner--prompt" role="status">
              <strong>Prompt</strong> {prompt}
            </div>
          ) : null}
          {outcome && current ? (
            <div className={`banner ${outcome.correct ? 'banner--good' : 'banner--bad'}`} role="status">
              <strong>
                {outcome.correct
                  ? outcome.powered
                    ? `Correct, power +${outcome.points}`
                    : `Correct +${outcome.points}`
                  : `Incorrect ${outcome.points}`}
              </strong>
              <p className="answerline">
                <span className="answerline__label">Answer:</span> {current.tossup.answerSanitized}
              </p>
            </div>
          ) : null}
        </div>

        <div className="controls">
          {phase === 'resolved' ? (
            <Button variant="primary" block hint="enter" onClick={() => void loadNext()} disabled={loading}>
              Next question
            </Button>
          ) : (
            <>
              <Button variant="buzz" hint="space" onClick={buzz} disabled={phase !== 'reading' || !current}>
                BUZZ
              </Button>
              {phase === 'reading' ? (
                <Button hint="→" onClick={reveal} disabled={!current || allShown}>
                  Next clue
                </Button>
              ) : (
                <form className="controls__answer answer-form" onSubmit={onSubmit}>
                  <TextInput
                    ref={inputRef}
                    value={given}
                    onChange={(e) => setGiven(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && e.shiftKey) {
                        e.preventDefault();
                        giveUp();
                      }
                    }}
                    placeholder={prompt ? 'be more specific, then Enter' : 'your answer, then Enter'}
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="go"
                    aria-label="Your answer"
                  />
                  <Button type="submit">Submit</Button>
                  <Button type="button" variant="ghost" onClick={giveUp}>
                    I don't know
                  </Button>
                </form>
              )}
            </>
          )}
        </div>

        <DepthSheet session={session} lifetime={lifetime} />

        {dry ? (
          <Sheet title="No questions">
            <p className="tiny muted">
              Nothing came back from QB Reader, the offline pack, or the local
              cache. Check the network or widen the filters in Settings.
            </p>
          </Sheet>
        ) : null}
      </div>
    </>
  );
}

function statusText(phase: Phase, allShown: boolean, prompted: boolean): string {
  if (prompted) return 'prompt, answer again';
  if (phase === 'buzzed') return 'buzzed, answer now';
  if (phase === 'resolved') return 'enter for the next question';
  return allShown ? 'every clue is out, buzz to answer' : 'space to buzz, arrow for the next clue';
}

function tallyText(t: { attempts: number; correct: number }): string {
  return t.attempts === 0 ? '-' : `${t.correct}/${t.attempts} ${pct(t.correct / t.attempts)}`;
}

/** Buzzes and accuracy by clue number, this session and all time. */
function DepthSheet({ session, lifetime }: { session: DepthStats; lifetime: DepthStats }) {
  const label = (i: number) => (i === DEPTH_BUCKETS - 1 ? `clue ${i + 1}+` : `clue ${i + 1}`);
  return (
    <Sheet title="Buzz depth">
      <p className="tiny muted">Right / buzzes on each clue. "End" is answering after every clue.</p>
      <p className="tiny">This session</p>
      <PillRow>
        {session.byClue.map((t, i) => (
          <StatPill key={i} label={label(i)} value={tallyText(t)} />
        ))}
        <StatPill label="end" value={tallyText(session.giveaway)} />
      </PillRow>
      <p className="tiny">All time</p>
      <PillRow>
        {lifetime.byClue.map((t, i) => (
          <StatPill key={i} label={label(i)} value={tallyText(t)} />
        ))}
        <StatPill label="end" value={tallyText(lifetime.giveaway)} />
      </PillRow>
    </Sheet>
  );
}
