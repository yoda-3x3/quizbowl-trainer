/**
 * Moderator mode: read a game to a room from one computer, in person.
 *
 * Big text, revealed a word at a time (Space / Right arrow) or as a whole
 * paragraph, a scoreboard for any number of teams or players with
 * +15 / +10 / -5 and bonus points, and an exact undo. Everything stays on
 * this device (scoreboard.ts persists the game to localStorage).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, ChipRow, Sheet, TextInput, filtersFrom, useSettings } from '../ui';
import { TossupQueue, fetchBonuses } from '../data/qbreader';
import { BUNDLED_BONUSES } from '../data/bundled';
import { parseQuestion } from '../engine/power';
import type { Bonus, Tossup } from '../types';
import {
  BONUS_MAX_PER_QUESTION,
  MAX_TEAMS,
  MIN_TEAMS,
  bonusOn,
  describe,
  lastAction,
  loadGame,
  newGame,
  renameTeam,
  saveGame,
  scoreBonus,
  scoreTossup,
  scoreboard,
  setQuestion,
  setTeamCount,
  undo,
  type ModGame,
  type TossupValue,
} from './scoreboard';
import '../play.css';

type Reveal = 'word' | 'paragraph';

const PREFS_KEY = 'qbt.moderator.prefs.v1';

function loadPrefs(): { reveal: Reveal; showAnswers: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Record<string, unknown> | null;
    return {
      reveal: raw?.reveal === 'paragraph' ? 'paragraph' : 'word',
      showAnswers: raw?.showAnswers !== false,
    };
  } catch {
    return { reveal: 'word', showAnswers: true };
  }
}

function savePrefs(p: { reveal: Reveal; showAnswers: boolean }): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* session only */
  }
}

export default function ModeratorScreen({ onExit }: { onExit(): void }) {
  const [settings] = useSettings();
  const filters = useMemo(() => filtersFrom(settings), [settings]);
  const queueRef = useRef<TossupQueue | null>(null);
  if (queueRef.current === null) queueRef.current = new TossupQueue(filters);
  useEffect(() => queueRef.current?.setFilters(filters), [filters]);

  const [game, setGameState] = useState<ModGame>(() => loadGame());
  const setGame = useCallback((f: (g: ModGame) => ModGame) => {
    setGameState((g) => {
      const next = f(g);
      saveGame(next);
      return next;
    });
  }, []);

  const [prefs, setPrefsState] = useState(loadPrefs);
  const setPrefs = (patch: Partial<typeof prefs>) =>
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      savePrefs(next);
      return next;
    });

  // Tossups read this session, so Back works.
  const [history, setHistory] = useState<Tossup[]>([]);
  const [index, setIndex] = useState(-1);
  const [shown, setShown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [answerOpen, setAnswerOpen] = useState(false);
  const [editTeams, setEditTeams] = useState(false);
  const bonusPool = useRef<Bonus[]>([]);
  const [bonus, setBonus] = useState<Bonus | null>(null);
  const [bonusShown, setBonusShown] = useState<boolean[]>([]);

  const tossup = index >= 0 ? history[index] ?? null : null;
  const parsed = useMemo(() => (tossup ? parseQuestion(tossup.questionSanitized) : null), [tossup]);
  const words = parsed?.words ?? [];
  const lines = scoreboard(game);
  const last = lastAction(game);

  const next = useCallback(async () => {
    if (index < history.length - 1) {
      setIndex(index + 1);
      setGame((g) => setQuestion(g, g.question + 1));
    } else {
      setLoading(true);
      const t = await queueRef.current!.next();
      setLoading(false);
      if (!t) return;
      setHistory((h) => [...h, t]);
      setIndex(history.length);
      if (index >= 0) setGame((g) => setQuestion(g, g.question + 1));
    }
    setShown(0);
    setAnswerOpen(false);
    setBonus(null);
  }, [history.length, index, setGame]);

  const back = useCallback(() => {
    if (index <= 0) return;
    setIndex(index - 1);
    setGame((g) => setQuestion(g, g.question - 1));
    setShown(0);
    setAnswerOpen(false);
    setBonus(null);
  }, [index, setGame]);

  const readBonus = useCallback(async () => {
    if (bonusPool.current.length === 0) {
      try {
        bonusPool.current = await fetchBonuses(filters, 10);
      } catch {
        bonusPool.current = [...BUNDLED_BONUSES].sort(() => Math.random() - 0.5);
      }
    }
    const b = bonusPool.current.shift() ?? null;
    setBonus(b);
    setBonusShown(b ? b.partsSanitized.map(() => false) : []);
  }, [filters]);

  const revealAll = () => setShown(words.length);
  const fullyShown = prefs.reveal === 'paragraph' || shown >= words.length;
  const visible = prefs.reveal === 'paragraph' ? words.length : shown;

  const award = useCallback(
    (team: number, points: TossupValue) => setGame((g) => scoreTossup(g, team, points)),
    [setGame],
  );

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable) return;
      if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'z' || ev.key === 'Z')) {
        ev.preventDefault();
        setGame(undo);
        return;
      }
      if (ev.ctrlKey || ev.metaKey) return;
      const digit = /^Digit([1-9])$/.exec(ev.code);
      if (digit) {
        const team = Number(digit[1]) - 1;
        if (team < game.teams.length) {
          ev.preventDefault();
          award(team, ev.altKey ? -5 : ev.shiftKey ? 15 : 10);
        }
        return;
      }
      if (ev.altKey) return;
      switch (ev.key) {
        case ' ':
        case 'ArrowRight':
          ev.preventDefault();
          if (!tossup) void next();
          else setShown((s) => Math.min(words.length, s + 1));
          break;
        case 'ArrowLeft':
          ev.preventDefault();
          setShown((s) => Math.max(0, s - 1));
          break;
        case 'r':
        case 'R':
          revealAll();
          break;
        case 'n':
        case 'N':
          void next();
          break;
        case 'b':
        case 'B':
          back();
          break;
        case 'a':
        case 'A':
          setAnswerOpen((o) => !o);
          break;
        case 'p':
        case 'P':
          setPrefs({ reveal: prefs.reveal === 'word' ? 'paragraph' : 'word' });
          break;
        case 'u':
        case 'U':
          setGame(undo);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // revealAll/setPrefs are recreated each render; the deps below cover what they read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [award, back, game.teams.length, next, prefs.reveal, setGame, tossup, words.length]);

  const showAnswer = prefs.showAnswers || answerOpen;

  return (
    <>
      <header className="topbar">
        <h1 className="topbar__title">Moderator</h1>
        <div className="topbar__right">
          <Button variant="ghost" small onClick={onExit}>
            Done
          </Button>
        </div>
      </header>

      <div className="app__body mod">
        <section className="mod-board" aria-label="Scoreboard">
          {lines.map((l, i) => (
            <div key={i} className="mod-team">
              <div className="mod-team__head">
                {editTeams ? (
                  <TextInput
                    value={game.teams[i] ?? ''}
                    onChange={(e) => setGame((g) => renameTeam(g, i, e.target.value))}
                    aria-label={`Name for team ${i + 1}`}
                    maxLength={40}
                  />
                ) : (
                  <span className="mod-team__name">
                    {i < 9 ? <kbd className="mod-kbd">{i + 1}</kbd> : null} {l.name}
                  </span>
                )}
                <strong className="mod-team__score nums" aria-live="polite">
                  {l.score}
                </strong>
              </div>
              <div className="mod-team__stats tiny muted nums">
                {l.powers}/{l.tens}/{l.negs} · bonus {l.bonus}
              </div>
              <div className="mod-team__buttons">
                <Button small onClick={() => award(i, 15)}>+15</Button>
                <Button small onClick={() => award(i, 10)}>+10</Button>
                <Button small variant="danger" onClick={() => award(i, -5)}>−5</Button>
                <Button
                  small
                  variant="ghost"
                  disabled={bonusOn(game, i, game.question) >= BONUS_MAX_PER_QUESTION}
                  onClick={() => setGame((g) => scoreBonus(g, i))}
                  title="Bonus part correct (+10, up to 30 per tossup)"
                >
                  B+10
                </Button>
              </div>
            </div>
          ))}
        </section>

        <div className="mod-bar">
          <Button small variant="ghost" disabled={!last} onClick={() => setGame(undo)} title="Undo (U or Ctrl+Z)">
            {last ? `Undo ${describe(game, last)}` : 'Undo'}
          </Button>
          <Button small variant="ghost" onClick={() => setEditTeams((v) => !v)}>
            {editTeams ? 'Done editing' : 'Edit teams'}
          </Button>
        </div>

        {editTeams ? (
          <Sheet title="Teams or players">
            <div className="row">
              <Button small disabled={game.teams.length <= MIN_TEAMS} onClick={() => setGame((g) => setTeamCount(g, g.teams.length - 1))}>
                − Remove
              </Button>
              <span className="tiny">{game.teams.length} on the board</span>
              <Button small disabled={game.teams.length >= MAX_TEAMS} onClick={() => setGame((g) => setTeamCount(g, g.teams.length + 1))}>
                + Add
              </Button>
              <Button
                small
                variant="danger"
                onClick={() => {
                  setGame(() => newGame(game.teams.length));
                  setHistory([]);
                  setIndex(-1);
                  setShown(0);
                  setBonus(null);
                }}
              >
                New game
              </Button>
            </div>
            <p className="tiny muted">Removing a team also removes its points.</p>
          </Sheet>
        ) : null}

        <div className="mod-bar">
          <span className="mod-bar__q nums">Tossup {game.question}</span>
          <ChipRow>
            <Chip label="Word by word" pressed={prefs.reveal === 'word'} onToggle={() => setPrefs({ reveal: 'word' })} />
            <Chip label="Paragraph" pressed={prefs.reveal === 'paragraph'} onToggle={() => setPrefs({ reveal: 'paragraph' })} />
            <Chip label="Show answers" pressed={prefs.showAnswers} onToggle={() => setPrefs({ showAnswers: !prefs.showAnswers })} />
          </ChipRow>
        </div>

        <div className="mod-read" aria-live="off">
          {tossup ? (
            words.slice(0, visible).map((w, i) => (
              <span
                key={i}
                className={[
                  'mod-word',
                  parsed?.powerIndex !== null && parsed?.powerIndex !== undefined && i <= parsed.powerIndex ? 'mod-word--power' : '',
                  prefs.reveal === 'word' && i === visible - 1 ? 'mod-word--current' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {w}
                {parsed?.powerIndex === i ? <span className="mod-power"> (*)</span> : null}{' '}
              </span>
            ))
          ) : (
            <span className="muted">{loading ? 'Loading a tossup.' : 'Press Space or Next to load the first tossup.'}</span>
          )}
        </div>

        {tossup ? (
          <div className="mod-answer">
            {showAnswer ? (
              <>
                <span className="answerline__label">Answer:</span> {tossup.answerSanitized}
              </>
            ) : (
              <button type="button" className="mod-answer__reveal" onClick={() => setAnswerOpen(true)}>
                Show answer (A)
              </button>
            )}
            <span className="tiny muted mod-answer__meta">
              {tossup.category} · {tossup.setName}
            </span>
          </div>
        ) : null}

        <div className="controls mod-controls">
          <Button variant="ghost" onClick={back} disabled={index <= 0}>
            Back
          </Button>
          {prefs.reveal === 'word' && tossup && !fullyShown ? (
            <>
              <Button onClick={() => setShown((s) => Math.min(words.length, s + 1))} hint="space">
                Next word
              </Button>
              <Button variant="ghost" onClick={revealAll} hint="R">
                Reveal all
              </Button>
            </>
          ) : null}
          <Button variant="primary" onClick={() => void next()} disabled={loading} hint="N">
            {tossup ? 'Next tossup' : 'Start'}
          </Button>
          {tossup ? (
            <Button variant="ghost" onClick={() => void readBonus()}>
              {bonus ? 'Another bonus' : 'Read a bonus'}
            </Button>
          ) : null}
        </div>

        {bonus ? (
          <Sheet title="Bonus">
            <p className="mod-bonus__leadin">{bonus.leadinSanitized}</p>
            {bonus.partsSanitized.map((part, i) => (
              <div key={i} className="mod-bonus__part">
                <p className="mod-bonus__text">
                  <strong>[{bonus.values?.[i] ?? 10}]</strong> {part}
                </p>
                {showAnswer || bonusShown[i] ? (
                  <p className="tiny">
                    <span className="answerline__label">Answer:</span> {bonus.answersSanitized[i]}
                  </p>
                ) : (
                  <button
                    type="button"
                    className="mod-answer__reveal"
                    onClick={() => setBonusShown((s) => s.map((v, k) => (k === i ? true : v)))}
                  >
                    Show answer
                  </button>
                )}
              </div>
            ))}
            <p className="tiny muted">Score each correct part with B+10 on the team that earned the bonus.</p>
          </Sheet>
        ) : null}

        <p className="tiny muted mod-help">
          Space / → next word · ← back a word · R reveal all · N next tossup · B previous · A answer · P word or
          paragraph · 1–9 give +10 · Shift+1–9 +15 · Alt+1–9 −5 · U undo
        </p>
      </div>
    </>
  );
}
