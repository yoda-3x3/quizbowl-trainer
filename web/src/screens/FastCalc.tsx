/**
 * Fast Calculations: 60 seconds of quick math, the kind a science tossup asks
 * for after the buzz (products, quotients, percentages, slopes, polygon
 * angles, averages, unit conversions).
 *
 * Problems come from a seeded generator (see practice/fastMath.ts). A wrong
 * answer shows the right one and moves on; the score is the number correct,
 * and the best is kept on this device. Not logged to the attempt log: these
 * are not quizbowl questions and have no category to file them under.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { checkNumeric, generateProblems, type Problem } from '../practice/fastMath';
import { readBest, recordBest } from '../practice/records';
import { useRoundClock, ROUND_SECONDS } from '../practice/round';
import PracticeTop, { isTyping } from '../practice/PracticeTop';
import { Button, PillRow, Sheet, StatPill, TextInput } from '../ui';
import { useLiveQuestionSignal } from '../chat/liveQuestion';

/** More than anyone answers in a minute. */
const ROUND_PROBLEMS = 200;

interface Result {
  problem: Problem;
  given: string;
  correct: boolean;
  ms: number;
}

export default function FastCalc({ onExit }: { onExit(): void }) {
  const clock = useRoundClock(ROUND_SECONDS);
  const inputRef = useRef<HTMLInputElement>(null);
  const shownAt = useRef(0);

  const [seed, setSeed] = useState(() => Date.now() >>> 0);
  const problems = useMemo(() => generateProblems(seed, ROUND_PROBLEMS), [seed]);
  const [index, setIndex] = useState(0);
  const [given, setGiven] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  const [best, setBest] = useState(readBest('fastcalc'));
  const [newBest, setNewBest] = useState(false);

  const running = clock.phase === 'running';
  useLiveQuestionSignal(running);
  const problem = problems[index] ?? null;

  const begin = useCallback(() => {
    setSeed((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0);
    setIndex(0);
    setGiven('');
    setResults([]);
    setNewBest(false);
    shownAt.current = performance.now();
    clock.start();
  }, [clock]);

  const score = results.filter((r) => r.correct).length;
  const scoreRef = useRef(score);
  scoreRef.current = score;
  useEffect(() => {
    if (clock.phase !== 'over') return;
    const r = recordBest('fastcalc', scoreRef.current);
    setBest(r.best);
    setNewBest(r.isNew);
  }, [clock.phase]);

  useEffect(() => {
    if (running) inputRef.current?.focus();
  }, [running, index]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (isTyping(ev) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const go =
        (clock.phase === 'ready' && (ev.code === 'Space' || ev.key === 'Enter')) ||
        (clock.phase === 'over' && ev.key === 'Enter');
      if (go) {
        ev.preventDefault();
        begin();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [begin, clock.phase]);

  const finish = useCallback(
    (answer: string, correct: boolean) => {
      if (!problem) return;
      const ms = Math.round(performance.now() - shownAt.current);
      setResults((prev) => [...prev, { problem, given: answer, correct, ms }]);
      setIndex((i) => i + 1);
      setGiven('');
      shownAt.current = performance.now();
    },
    [problem],
  );

  const onSubmit = useCallback(
    (ev: FormEvent) => {
      ev.preventDefault();
      if (!running || !problem) return;
      const answer = given.trim();
      if (!answer) return;
      finish(answer, checkNumeric(answer, problem.answer));
    },
    [finish, given, problem, running],
  );

  const skip = useCallback(() => {
    if (running && problem) finish('', false);
  }, [finish, problem, running]);

  const last = results[results.length - 1];
  const misses = results.filter((r) => !r.correct);
  const meanMs =
    score > 0
      ? Math.round(results.filter((r) => r.correct).reduce((a, r) => a + r.ms, 0) / score)
      : null;

  return (
    <>
      <PracticeTop title="Fast Calculations" onExit={onExit}>
        <StatPill label="best" value={String(best)} tone="gold" />
      </PracticeTop>

      <div className="app__body">
        {clock.phase === 'ready' ? (
          <Sheet title="60 seconds of quick math">
            <p className="tiny">
              Products, quotients, percentages, slopes, polygon angles, averages
              and unit conversions. Every answer is a whole number or a short
              decimal; fractions like 3/4 also work. Enter submits, Shift+Enter
              skips.
            </p>
            <Button variant="primary" block hint="space" onClick={begin}>
              Start
            </Button>
          </Sheet>
        ) : null}

        {running && problem ? (
          <>
            <p className="read read--card">{problem.prompt}</p>
            <div className="status muted">
              <span role="status">{problem.unit ? `answer in ${problem.unit}` : 'type the number, Enter'}</span>
              <span className="nums">
                <span className="clock">{clock.secondsLeft}s</span> / {score} right
              </span>
            </div>
            <div className="tossup-outcome">
              {last ? (
                <div className={`banner ${last.correct ? 'banner--good' : 'banner--bad'}`}>
                  <strong>{last.correct ? 'Correct' : last.given ? 'Incorrect' : 'Skipped'}</strong>{' '}
                  {last.problem.prompt} = {last.problem.answer}
                  {last.problem.unit ? ` ${last.problem.unit}` : ''}
                </div>
              ) : null}
            </div>
            <div className="controls">
              <form className="controls__answer answer-form" onSubmit={onSubmit}>
                <TextInput
                  ref={inputRef}
                  value={given}
                  onChange={(e) => setGiven(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.shiftKey) {
                      e.preventDefault();
                      skip();
                    }
                  }}
                  inputMode="decimal"
                  enterKeyHint="go"
                  placeholder="answer, then Enter"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-label="Your answer"
                />
                <Button type="submit">Submit</Button>
                <Button type="button" variant="ghost" onClick={skip}>
                  Skip
                </Button>
              </form>
            </div>
          </>
        ) : null}

        {clock.phase === 'over' ? (
          <>
            <Sheet title="Time">
              <PillRow>
                <StatPill label="score" value={String(score)} tone="accent" />
                <StatPill label="tried" value={String(results.length)} />
                <StatPill
                  label="avg"
                  value={meanMs === null ? '-' : `${(meanMs / 1000).toFixed(1)}s`}
                  title="Mean time per correct answer"
                />
                <StatPill label="best" value={String(best)} tone="gold" />
              </PillRow>
              {newBest ? <p className="tiny">New personal best.</p> : null}
              <Button variant="primary" block hint="enter" onClick={begin}>
                Play again
              </Button>
            </Sheet>
            {misses.length > 0 ? (
              <Sheet title="Missed">
                {misses.map((r, i) => (
                  <p key={i} className="tiny">
                    {r.problem.prompt} = <strong>{r.problem.answer}</strong>
                    {r.problem.unit ? ` ${r.problem.unit}` : ''}
                    <span className="muted"> ({r.given ? `you said ${r.given}` : 'skipped'})</span>
                  </p>
                ))}
              </Sheet>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}
