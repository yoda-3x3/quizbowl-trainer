/**
 * First Lines: answer a tossup from its opening sentence alone.
 *
 * The answer field is open from the start, because reading the first line and
 * answering is the whole drill. An answer is a buzz at the end of that line:
 * it logs as an ordinary tossup attempt at that word (power if right, a neg
 * if wrong), the same as buzzing there on the Tossup screen. "I don't know"
 * reveals the question without logging, since nothing was buzzed.
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import RankLoader from '../RankLoader';
import { judge } from '../engine/judge';
import { append } from '../engine/log';
import { firstLine, splitClues, type Clue, type SplitQuestion } from '../practice/clues';
import { clueAttempt } from '../practice/attempt';
import { addToTally, readFirstLines, recordFirstLine, type Tally } from '../practice/records';
import { useTossupStream } from '../practice/useTossupStream';
import PracticeTop, { isTyping } from '../practice/PracticeTop';
import { Button, Sheet, StatPill, TextInput, pct, useSettings } from '../ui';
import { useLiveQuestionSignal } from '../chat/liveQuestion';
import type { Tossup } from '../types';

interface Current {
  tossup: Tossup;
  split: SplitQuestion;
  line: Clue;
}

interface Outcome {
  correct: boolean;
  /** null when the player gave up (nothing logged). */
  points: number | null;
}

export default function FirstLines({ onExit }: { onExit(): void }) {
  const [settings] = useSettings();
  const stream = useTossupStream();
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const shownAt = useRef(0);

  const [current, setCurrent] = useState<Current | null>(null);
  const [loading, setLoading] = useState(true);
  const [dry, setDry] = useState(false);
  const [given, setGiven] = useState('');
  const [prompt, setPrompt] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [session, setSession] = useState<Tally>({ attempts: 0, correct: 0 });
  const [lifetime, setLifetime] = useState<Tally>(readFirstLines);

  useLiveQuestionSignal(current !== null && outcome === null);

  const loadNext = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    let next: Current | null = null;
    for (let tries = 0; next === null && tries < 10; tries++) {
      const t = await stream.next();
      if (!t) break;
      const line = firstLine(t.questionSanitized);
      if (line) next = { tossup: t, split: splitClues(t.questionSanitized), line };
    }
    setLoading(false);
    setDry(next === null);
    setCurrent(next);
    setGiven('');
    setPrompt(null);
    setOutcome(null);
    shownAt.current = performance.now();
    busyRef.current = false;
  }, [stream]);

  useEffect(() => {
    void loadNext();
    // Once on mount; later questions load on demand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = current !== null && outcome === null;
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open, prompt, current]);

  const resolve = useCallback(
    (answer: string, correct: boolean) => {
      if (!current) return;
      const { event, points } = clueAttempt({
        tossup: current.tossup,
        split: current.split,
        buzzWordIndex: current.line.endWord,
        given: answer,
        directive: correct ? 'accept' : 'reject',
        msToAnswer: Math.round(performance.now() - shownAt.current),
        now: Date.now(),
      });
      void append(event);
      setOutcome({ correct, points });
      setSession((s) => addToTally(s, correct));
      setLifetime(recordFirstLine(correct));
    },
    [current],
  );

  const onSubmit = useCallback(
    (ev: FormEvent) => {
      ev.preventDefault();
      if (!open || !current) return;
      const answer = given.trim();
      if (!answer) return;
      const j = judge(current.tossup.answer || current.tossup.answerSanitized, answer, settings.strictness);
      if (j.directive === 'prompt') {
        setPrompt(j.directedPrompt ?? 'Be more specific');
        setGiven('');
        return;
      }
      resolve(answer, j.directive === 'accept');
    },
    [current, given, open, resolve, settings.strictness],
  );

  const giveUp = useCallback(() => {
    if (!open) return;
    setOutcome({ correct: false, points: null });
    setSession((s) => addToTally(s, false));
    setLifetime(recordFirstLine(false));
  }, [open]);

  // Enter or N moves on once the answer is shown.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (isTyping(ev) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (outcome && (ev.key === 'Enter' || ev.key === 'n' || ev.key === 'N')) {
        ev.preventDefault();
        void loadNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loadNext, outcome]);

  const rest = current
    ? current.split.words.slice(current.line.endWord + 1).join(' ')
    : '';

  return (
    <>
      <PracticeTop title="First Lines" onExit={onExit}>
        <StatPill
          label="acc"
          value={session.attempts === 0 ? '-' : pct(session.correct / session.attempts)}
          title="Accuracy this session"
        />
      </PracticeTop>

      <div className="app__body">
        <div className="tossup-stats">
          <span className="tossup-stats__line">
            <strong className="nums">
              {session.correct}/{session.attempts}
            </strong>{' '}
            this session
            <span className="muted">
              {' '}
              ({lifetime.correct}/{lifetime.attempts} all time
              {lifetime.attempts > 0 ? `, ${pct(lifetime.correct / lifetime.attempts)}` : ''})
            </span>
          </span>
        </div>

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
            <span>{current.line.text}</span>
            {outcome && rest ? <span className="read__rest"> {rest}</span> : null}
          </p>
        ) : null}

        <div className={`status ${prompt ? 'status--prompt' : 'muted'}`}>
          <span role="status">
            {outcome ? 'enter for the next question' : prompt ? 'prompt, answer again' : 'answer from the first line'}
          </span>
        </div>

        <div className="tossup-outcome">
          {prompt && !outcome ? (
            <div className="banner banner--prompt" role="status">
              <strong>Prompt</strong> {prompt}
            </div>
          ) : null}
          {outcome && current ? (
            <div className={`banner ${outcome.correct ? 'banner--good' : 'banner--bad'}`} role="status">
              <strong>
                {outcome.points === null
                  ? 'Revealed'
                  : outcome.correct
                    ? `Correct +${outcome.points}`
                    : `Incorrect ${outcome.points}`}
              </strong>
              <p className="answerline">
                <span className="answerline__label">Answer:</span> {current.tossup.answerSanitized}
              </p>
            </div>
          ) : null}
        </div>

        <div className="controls">
          {outcome ? (
            <Button variant="primary" block hint="enter" onClick={() => void loadNext()} disabled={loading}>
              Next question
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
                disabled={!open}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                aria-label="Your answer"
              />
              <Button type="submit" disabled={!open}>
                Submit
              </Button>
              <Button type="button" variant="ghost" disabled={!open} onClick={giveUp}>
                I don't know
              </Button>
            </form>
          )}
        </div>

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
