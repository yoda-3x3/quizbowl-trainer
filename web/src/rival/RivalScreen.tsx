/**
 * AI Rival practice: you and a named AI hear the same tossup. It buzzes a
 * little before your usual buzz point, types its answer, and keeps pace as
 * you improve (see model.ts). Local only: scores live on this device.
 *
 * Not a bot account. It never touches ratings, the leaderboard, Quick Play
 * or rooms, and it is always labelled AI.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button, Chip, ChipRow, Sheet, TextInput, filtersFrom, useSettings } from '../ui';
import { TossupQueue } from '../data/qbreader';
import { buildSchedule, revealedAt, revealedCharsAt } from '../engine/pacing';
import { parseQuestion } from '../engine/power';
import { judge } from '../engine/judge';
import { all } from '../engine/log';
import { summary } from '../learn/derive';
import { answerDelay, botAnswer } from '../../workers/room/bots';
import { effectFor, useBuzzEffect } from '../cosmetics/effects';
import type { Tossup } from '../types';
import {
  PERSONAS,
  addRound,
  loadRecord,
  personaById,
  planRival,
  playerForm,
  rivalProfile,
  saveRecord,
  type FormSeed,
  type RivalRecord,
} from './model';
import { newRound, playerAnswer, playerBuzz, playerDepth, rivalAnswer, tick, type RoundState } from './match';
import '../play.css';

const TICK_MS = 30;

export default function RivalScreen({ onExit }: { onExit(): void }) {
  const [settings] = useSettings();
  const [record, setRecord] = useState<RivalRecord>(() => loadRecord());
  const persona = personaById(record.persona);
  const [started, setStarted] = useState(false);
  const [seed, setSeed] = useState<FormSeed | null>(null);

  const queueRef = useRef<TossupQueue | null>(null);
  const filters = useMemo(() => filtersFrom(settings), [settings]);
  if (queueRef.current === null) queueRef.current = new TossupQueue(filters);
  useEffect(() => queueRef.current?.setFilters(filters), [filters]);

  const [tossup, setTossup] = useState<Tossup | null>(null);
  const [round, setRound] = useState<RoundState | null>(null);
  const [loading, setLoading] = useState(false);
  const [dry, setDry] = useState(false);
  const [chars, setChars] = useState(0);
  const [given, setGiven] = useState('');
  const [prompt, setPrompt] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [rivalTyped, setRivalTyped] = useState('');
  const [session, setSession] = useState({ you: 0, rival: 0 });
  const [roundNo, setRoundNo] = useState(0);

  const clock = useRef({
    words: [] as string[],
    schedule: [] as number[],
    fullLen: 0,
    startedAt: 0,
    pausedAt: 0,
    shownWords: 0,
    shownChars: 0,
  });
  const roundRef = useRef<RoundState | null>(null);
  roundRef.current = round;
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    void all().then((events) => {
      const s = summary(events);
      setSeed({ accuracy: s.accuracy, depth: s.meanBuzzFraction, heard: s.heard });
    });
  }, []);

  const form = useMemo(() => playerForm(record.rounds, seed), [record.rounds, seed]);

  const loadNext = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    setDry(false);
    const next = await queueRef.current!.next();
    setLoading(false);
    busyRef.current = false;
    if (!next) {
      setDry(true);
      return;
    }
    const parsed = parseQuestion(next.questionSanitized);
    const schedule = buildSchedule(parsed.words, settings.wpm);
    const plan = planRival(rivalProfile(form, persona), schedule, Math.random);
    clock.current = {
      words: parsed.words,
      schedule,
      fullLen: parsed.words.join(' ').length,
      startedAt: performance.now(),
      pausedAt: 0,
      shownWords: 0,
      shownChars: 0,
    };
    setRoundNo((k) => k + 1);
    setTossup(next);
    setChars(0);
    setGiven('');
    setPrompt(null);
    setRivalTyped('');
    setSecondsLeft(null);
    setRound(newRound(parsed.words.length, parsed.powerIndex, plan));
  }, [form, persona, settings.wpm]);

  const phase = round?.phase ?? null;

  // Reading clock: runs only while reading, and picks up where it paused
  // after a buzz that went wrong.
  useEffect(() => {
    if (phase !== 'reading') return;
    const c = clock.current;
    if (c.pausedAt > 0) {
      c.startedAt += performance.now() - c.pausedAt;
      c.pausedAt = 0;
    }
    const id = window.setInterval(() => {
      const elapsed = performance.now() - c.startedAt;
      const n = Math.max(c.shownWords, revealedAt(c.schedule, elapsed));
      const ch = Math.max(c.shownChars, revealedCharsAt(c.words, c.schedule, elapsed));
      c.shownWords = n;
      c.shownChars = ch;
      setChars(ch);
      // The question only counts as finished once the last word's letters
      // are all on screen, not when that word merely starts typing.
      const words = n >= c.words.length && ch < c.fullLen ? c.words.length - 1 : n;
      setRound((r) => (r ? tick(r, words) : r));
    }, TICK_MS);
    return () => {
      window.clearInterval(id);
      c.pausedAt = performance.now();
    };
  }, [phase, roundNo]);

  // The rival buzzed: it types its answer, then it is judged.
  useEffect(() => {
    if (phase !== 'rival' || !round?.plan || !tossup) return;
    const text = botAnswer(round.plan.correct, tossup.answerSanitized, Math.random);
    const delay = answerDelay(Math.random);
    const started = performance.now();
    setRivalTyped('');
    const id = window.setInterval(() => {
      const t = (performance.now() - started) / delay;
      setRivalTyped(text.slice(0, Math.ceil(Math.min(1, t) * text.length)));
      if (t >= 1) {
        window.clearInterval(id);
        setRound((r) => (r ? rivalAnswer(r) : r));
      }
    }, 50);
    return () => window.clearInterval(id);
    // Once per rival buzz.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase === 'rival', roundNo]);

  // Your answer clock.
  const answering = phase === 'player' || phase === 'end';
  useEffect(() => {
    if (!answering) {
      setSecondsLeft(null);
      return;
    }
    inputRef.current?.focus();
    const deadline = performance.now() + settings.postBuzzSeconds * 1000;
    setSecondsLeft(settings.postBuzzSeconds);
    const id = window.setInterval(() => {
      const left = deadline - performance.now();
      if (left <= 0) {
        window.clearInterval(id);
        setPrompt(null);
        setRound((r) => (r ? playerAnswer(r, false) : r));
      } else {
        setSecondsLeft(Math.ceil(left / 1000));
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [answering, settings.postBuzzSeconds]);

  // Record the round once it resolves.
  const resolvedKey = phase === 'resolved' && tossup ? `${roundNo}:${tossup.id}` : null;
  const recordedRef = useRef<string | null>(null);
  useEffect(() => {
    const r = roundRef.current;
    if (!resolvedKey || !r || recordedRef.current === resolvedKey) return;
    recordedRef.current = resolvedKey;
    setSession((s) => ({ you: s.you + r.playerPoints, rival: s.rival + r.rivalPoints }));
    setRecord((rec) => {
      const next = addRound(rec, {
        at: Date.now(),
        playerCorrect: r.playerCorrect,
        playerDepth: r.playerCorrect ? playerDepth(r) : null,
        playerPoints: r.playerPoints,
        rivalPoints: r.rivalPoints,
      });
      saveRecord(next);
      return next;
    });
  }, [resolvedKey]);

  const effect =
    phase === 'resolved' && round && round.playerCorrect !== null
      ? effectFor(round.playerPoints, round.winner === 'player' && round.powered)
      : null;
  useBuzzEffect(effect, resolvedKey, cardRef);

  const buzz = useCallback(() => {
    setRound((r) => (r ? playerBuzz(r, clock.current.shownWords) : r));
  }, []);

  const submit = useCallback(
    (ev?: FormEvent) => {
      ev?.preventDefault();
      if (!answering || !tossup) return;
      const j = judge(tossup.answer || tossup.answerSanitized, given, settings.strictness);
      if (j.directive === 'prompt') {
        setPrompt(j.directedPrompt ?? 'Be more specific');
        setGiven('');
        return;
      }
      setPrompt(null);
      setRound((r) => (r ? playerAnswer(r, j.directive === 'accept') : r));
    },
    [answering, given, settings.strictness, tossup],
  );

  useEffect(() => {
    if (!started) return;
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
      if (typing || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (ev.code === 'Space' && phase === 'reading' && !round?.playerLocked) {
        ev.preventDefault();
        buzz();
      } else if (ev.key === 'Enter' && phase === 'resolved') {
        ev.preventDefault();
        void loadNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [buzz, loadNext, phase, round?.playerLocked, started]);

  const begin = () => {
    setStarted(true);
    setSession({ you: 0, rival: 0 });
    void loadNext();
  };

  const name = persona.name;
  const fullText = clock.current.words.join(' ');

  return (
    <>
      <header className="topbar">
        <h1 className="topbar__title">AI Rival</h1>
        <div className="topbar__right">
          <Button variant="ghost" small onClick={onExit}>
            Done
          </Button>
        </div>
      </header>

      <div className="app__body">
        {!started ? (
          <Sheet title="Pick your rival">
            <p className="tiny muted">
              An AI opponent hears the same tossup and buzzes a little before
              your usual buzz point. It learns from your recent answers here,
              so it gets sharper as you do. It is a practice AI, not a player:
              it has no rank and its scores stay on this device.
            </p>
            <ChipRow>
              {PERSONAS.map((p) => (
                <Chip
                  key={p.id}
                  label={`${p.name} · AI`}
                  pressed={p.id === persona.id}
                  onToggle={() =>
                    setRecord((rec) => {
                      const next = { ...rec, persona: p.id };
                      saveRecord(next);
                      return next;
                    })
                  }
                />
              ))}
            </ChipRow>
            <p className="tiny">{persona.blurb}</p>
            <p className="tiny muted">
              Right now it reads you at {Math.round(form.accuracy * 100)}% accuracy, buzzing about{' '}
              {Math.round(form.depth * 100)}% of the way in.
              {record.rounds.length > 0
                ? ` All-time: you ${record.you}, ${name} ${record.rival}.`
                : ''}
            </p>
            <Button variant="primary" block onClick={begin}>
              Play {name}
            </Button>
          </Sheet>
        ) : (
          <>
            <div className="rival-score" aria-label="Score">
              <div className="rival-score__side">
                <span className="rival-score__label">You</span>
                <strong className="nums">{session.you}</strong>
              </div>
              <div className="rival-score__side rival-score__side--ai">
                <span className="rival-score__label">
                  {name} <span className="ai-badge">AI</span>
                </span>
                <strong className="nums">{session.rival}</strong>
              </div>
            </div>

            <div className="meta meta--fixed">
              <span>{tossup ? `${tossup.category} / ${tossup.subcategory}` : loading ? 'loading' : ''}</span>
              <span>{tossup ? `${tossup.setName} / diff ${tossup.difficulty}` : ''}</span>
            </div>

            <div className="read read--card rival-read" ref={cardRef}>
              {tossup && round ? (
                phase === 'resolved' ? (
                  <ResolvedText words={clock.current.words} round={round} shown={clock.current.shownWords} rivalName={name} />
                ) : (
                  <>
                    {fullText.slice(0, chars)}
                    <span className="read__caret rival-caret" aria-hidden="true" />
                  </>
                )
              ) : (
                <span className="muted">{dry ? 'Out of questions. Widen the filters in Settings.' : 'Loading the first tossup.'}</span>
              )}
            </div>

            <div className={`status ${phase === 'rival' ? 'status--buzzed' : answering ? 'status--buzzed' : 'muted'}`}>
              <span role="status">
                {phase === 'rival'
                  ? `${name} (AI) buzzed`
                  : phase === 'player'
                    ? 'buzzed, answer now'
                    : phase === 'end'
                      ? 'end of question, answer anyway'
                      : phase === 'reading'
                        ? round?.playerLocked
                          ? `you're out, ${name} may still buzz`
                          : round?.rivalLocked
                            ? `${name} negged, keep listening`
                            : 'reading, space to buzz'
                        : phase === 'resolved'
                          ? 'enter for the next tossup'
                          : ''}
              </span>
              <span className="nums">{secondsLeft !== null ? <span className="clock">{secondsLeft}s</span> : null}</span>
            </div>

            <div className="tossup-outcome">
              {phase === 'rival' || (round?.rivalCorrect !== null && round?.rivalCorrect !== undefined) ? (
                <p className="rival-typing" aria-live="polite">
                  <span className="ai-badge">AI</span> <strong>{name}:</strong> {rivalTyped}
                  {phase === 'rival' ? <span className="rival-typing__cursor" aria-hidden="true" /> : null}
                  {round?.rivalCorrect === false ? <span className="rival-typing__verdict"> (wrong)</span> : null}
                </p>
              ) : null}
              {prompt ? (
                <div className="banner banner--prompt" role="status">
                  <strong>Prompt</strong> {prompt}
                </div>
              ) : null}
              {phase === 'resolved' && round && tossup ? <Outcome round={round} tossup={tossup} rivalName={name} /> : null}
            </div>

            <div className="controls">
              {phase === 'resolved' ? (
                <Button variant="primary" block hint="enter" onClick={() => void loadNext()} disabled={loading}>
                  Next tossup
                </Button>
              ) : (
                <>
                  <Button variant="buzz" hint="space" onClick={buzz} disabled={phase !== 'reading' || round?.playerLocked}>
                    BUZZ
                  </Button>
                  <form className="controls__answer answer-form" onSubmit={submit}>
                    <TextInput
                      ref={inputRef}
                      value={given}
                      onChange={(e) => setGiven(e.target.value)}
                      placeholder={answering ? 'your answer, then Enter' : 'buzz first'}
                      disabled={!answering}
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-label="Your answer"
                    />
                    <Button type="submit" disabled={!answering}>
                      Submit
                    </Button>
                  </form>
                </>
              )}
            </div>

            <p className="tiny muted">
              {name} is reading you at {Math.round(form.accuracy * 100)}% accuracy, about{' '}
              {Math.round(form.depth * 100)}% deep. Scores stay on this device.
            </p>
          </>
        )}
      </div>
    </>
  );
}

function Outcome({ round, tossup, rivalName }: { round: RoundState; tossup: Tossup; rivalName: string }) {
  const you = round.winner === 'player';
  const ai = round.winner === 'rival';
  const head = you
    ? round.powered
      ? `You took it, power +${round.playerPoints}`
      : `You took it +${round.playerPoints}`
    : ai
      ? `${rivalName} (AI) took it${round.powered ? ', power' : ''} +${round.rivalPoints}`
      : 'Nobody got it';
  return (
    <div className={`banner ${you ? 'banner--good' : 'banner--bad'}`} role="status">
      <strong>{head}</strong>
      {round.playerPoints < 0 ? <span className="tiny"> · you negged {round.playerPoints}</span> : null}
      {round.rivalPoints < 0 ? <span className="tiny"> · {rivalName} negged {round.rivalPoints}</span> : null}
      <p className="answerline">
        <span className="answerline__label">Answer:</span> {tossup.answerSanitized}
      </p>
    </div>
  );
}

/** The whole question, with where each side buzzed marked in it. */
function ResolvedText({
  words,
  round,
  shown,
  rivalName,
}: {
  words: string[];
  round: RoundState;
  shown: number;
  rivalName: string;
}) {
  return (
    <>
      {words.map((w, i) => (
        <span key={i} className={i >= shown ? 'read__rest' : undefined}>
          {w}
          {round.playerBuzzWord === i ? (
            <span className="read__buzz" title="Where you buzzed">
              (you)
            </span>
          ) : null}
          {round.rivalBuzzWord === i ? (
            <span className="read__buzz read__buzz--ai" title={`Where ${rivalName} (AI) buzzed`}>
              (AI)
            </span>
          ) : null}{' '}
        </span>
      ))}
    </>
  );
}
