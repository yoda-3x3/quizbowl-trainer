/**
 * Lightning: name as many answers as you can from late clues in 60 seconds.
 *
 * Each card is the "For 10 points" end of a real tossup (see `lightningClue`).
 * No buzzer and no negs: type, Enter, next. Judged by the same answer checker
 * as everything else, prompts included. The score is the number correct and
 * the best one is kept on this device.
 *
 * Not logged to the attempt log: a giveaway on its own is not a heard tossup,
 * and logging it would inflate accuracy and drag buzz-point stats late.
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import RankLoader from '../RankLoader';
import { judge } from '../engine/judge';
import { lightningClue } from '../practice/clues';
import { readBest, recordBest } from '../practice/records';
import { useRoundClock, ROUND_SECONDS } from '../practice/round';
import { useTossupStream } from '../practice/useTossupStream';
import PracticeTop, { isTyping } from '../practice/PracticeTop';
import { Button, PillRow, Sheet, StatPill, TextInput, useSettings } from '../ui';
import { useLiveQuestionSignal } from '../chat/liveQuestion';
import type { Tossup } from '../types';

interface Card {
  tossup: Tossup;
  clue: string;
}

interface Result {
  card: Card;
  given: string;
  correct: boolean;
}

/** Cards kept ready ahead of the player, so Enter never waits on the network. */
const BUFFER = 3;

export default function Lightning({ onExit }: { onExit(): void }) {
  const [settings] = useSettings();
  const stream = useTossupStream();
  const clock = useRoundClock(ROUND_SECONDS);
  const inputRef = useRef<HTMLInputElement>(null);
  const bufferRef = useRef<Card[]>([]);
  const fillingRef = useRef<Promise<void> | null>(null);

  const [card, setCard] = useState<Card | null>(null);
  const [given, setGiven] = useState('');
  const [prompt, setPrompt] = useState<string | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [dry, setDry] = useState(false);
  const [best, setBest] = useState(readBest('lightning'));
  const [newBest, setNewBest] = useState(false);

  const running = clock.phase === 'running';
  useLiveQuestionSignal(running);

  const fill = useCallback(() => {
    if (fillingRef.current) return fillingRef.current;
    fillingRef.current = (async () => {
      for (let tries = 0; bufferRef.current.length < BUFFER && tries < 10; tries++) {
        const t = await stream.next();
        if (!t) break;
        const clue = lightningClue(t.questionSanitized);
        if (clue) bufferRef.current.push({ tossup: t, clue });
      }
    })().finally(() => {
      fillingRef.current = null;
    });
    return fillingRef.current;
  }, [stream]);

  const advance = useCallback(async () => {
    if (bufferRef.current.length === 0) await fill();
    const next = bufferRef.current.shift() ?? null;
    setCard(next);
    setDry(next === null);
    setGiven('');
    setPrompt(null);
    void fill();
  }, [fill]);

  // Warm the buffer while the player reads the intro.
  useEffect(() => {
    void fill();
  }, [fill]);

  const begin = useCallback(() => {
    setResults([]);
    setNewBest(false);
    clock.start();
    void advance();
  }, [advance, clock]);

  // Personal best, once per finished round.
  const score = results.filter((r) => r.correct).length;
  const scoreRef = useRef(score);
  scoreRef.current = score;
  useEffect(() => {
    if (clock.phase !== 'over') return;
    const r = recordBest('lightning', scoreRef.current);
    setBest(r.best);
    setNewBest(r.isNew);
  }, [clock.phase]);

  useEffect(() => {
    if (running && card) inputRef.current?.focus();
  }, [running, card, prompt]);

  // Space or Enter starts; Enter plays again from the summary.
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
      if (!card) return;
      setResults((prev) => [...prev, { card, given: answer, correct }]);
      void advance();
    },
    [advance, card],
  );

  const onSubmit = useCallback(
    (ev: FormEvent) => {
      ev.preventDefault();
      if (!running || !card) return;
      const answer = given.trim();
      if (!answer) return;
      const j = judge(card.tossup.answer || card.tossup.answerSanitized, answer, settings.strictness);
      if (j.directive === 'prompt') {
        setPrompt(j.directedPrompt ?? 'Be more specific');
        setGiven('');
        return;
      }
      finish(answer, j.directive === 'accept');
    },
    [card, finish, given, running, settings.strictness],
  );

  const skip = useCallback(() => {
    if (running && card) finish('', false);
  }, [card, finish, running]);

  const last = results[results.length - 1];

  return (
    <>
      <PracticeTop title="Lightning" onExit={onExit}>
        <StatPill label="best" value={String(best)} tone="gold" />
      </PracticeTop>

      <div className="app__body">
        {clock.phase === 'ready' ? (
          <Sheet title="60 seconds of giveaways">
            <p className="tiny">
              Each card is the last clue of a real tossup. Type the answer and
              press Enter; Shift+Enter skips. Wrong answers cost nothing but
              time. Your score is how many you get right.
            </p>
            <Button variant="primary" block hint="space" onClick={begin}>
              Start
            </Button>
          </Sheet>
        ) : null}

        {running ? (
          <>
            <div className="meta meta--fixed">
              <span>{card ? `${card.tossup.category} / ${card.tossup.subcategory}` : 'loading'}</span>
              <span>{stream.isOffline() ? 'offline pack' : ''}</span>
            </div>
            {card ? (
              <p className="read read--card">{card.clue}</p>
            ) : dry ? null : (
              <RankLoader label="Loading questions" />
            )}
            <div className={`status ${prompt ? 'status--prompt' : 'muted'}`}>
              <span role="status">{prompt ? 'prompt, answer again' : 'type the answer, Enter'}</span>
              <span className="nums">
                <span className="clock">{clock.secondsLeft}s</span> / {score} right
              </span>
            </div>
            <div className="tossup-outcome">
              {prompt ? (
                <div className="banner banner--prompt" role="status">
                  <strong>Prompt</strong> {prompt}
                </div>
              ) : last ? (
                <div className={`banner ${last.correct ? 'banner--good' : 'banner--bad'}`}>
                  <strong>{last.correct ? 'Correct' : last.given ? 'Incorrect' : 'Skipped'}</strong>
                  <p className="answerline">
                    <span className="answerline__label">Answer:</span>{' '}
                    {last.card.tossup.answerSanitized}
                  </p>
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
                  placeholder={prompt ? 'be more specific, then Enter' : 'your answer, then Enter'}
                  disabled={!card}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  aria-label="Your answer"
                />
                <Button type="submit" disabled={!card}>
                  Submit
                </Button>
                <Button type="button" variant="ghost" disabled={!card} onClick={skip}>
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
                <StatPill label="best" value={String(best)} tone="gold" />
              </PillRow>
              {newBest ? <p className="tiny">New personal best.</p> : null}
              <Button variant="primary" block hint="enter" onClick={begin}>
                Play again
              </Button>
            </Sheet>
            {results.length > 0 ? <RoundList results={results} /> : null}
          </>
        ) : null}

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

function RoundList({ results }: { results: Result[] }) {
  return (
    <Sheet title="This round">
      {results.map((r, i) => (
        <div key={`${r.card.tossup.id}-${i}`} className={`banner ${r.correct ? 'banner--good' : 'banner--bad'}`}>
          <p className="tiny muted">{r.card.clue}</p>
          <p className="answerline">
            <span className="answerline__label">Answer:</span> {r.card.tossup.answerSanitized}
          </p>
          {!r.correct ? (
            <p className="tiny muted">{r.given ? `You said: ${r.given}` : 'Skipped'}</p>
          ) : null}
        </div>
      ))}
    </Sheet>
  );
}
