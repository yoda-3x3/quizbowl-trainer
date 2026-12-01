/**
 * Flashcards: a clue on the front, the answer on the back, scheduled with
 * spaced repetition (flashcards.ts). Sources are Missed Clues, starred
 * questions and question folders; the schedule syncs with the account.
 */

import { useEffect, useMemo, useState } from 'react';
import { Button, Chip, ChipRow, PillRow, StatPill } from '../../ui';
import { listStarred } from '../../data/starred';
import { setItem, useUserData } from '../../userData';
import { missedClueCards } from '../clues';
import {
  asSrState,
  buildDeck,
  cardsFromClueCards,
  cardsFromTossups,
  frontClue,
  review,
  type CardSource,
  type Flashcard,
  type Grade,
  type SrState,
} from '../flashcards';
import { folderList } from '../notes';
import { ToolShell, type ToolProps } from './shared';
import type { Tossup } from '../../types';

const SOURCES: Array<{ id: CardSource; label: string }> = [
  { id: 'missed', label: 'Missed clues' },
  { id: 'starred', label: 'Starred' },
  { id: 'folder', label: 'Folders' },
];

const GRADES: Array<{ id: Grade; label: string }> = [
  { id: 'again', label: 'Again' },
  { id: 'hard', label: 'Hard' },
  { id: 'good', label: 'Good' },
  { id: 'easy', label: 'Easy' },
];

function when(due: number, now: number): string {
  const h = Math.round((due - now) / 3_600_000);
  if (h < 1) return 'within the hour';
  if (h < 36) return `in ${h}h`;
  return `in ${Math.round(h / 24)} days`;
}

export default function Flashcards({ events, onExit }: ToolProps) {
  const [starred, setStarred] = useState<Tossup[] | null>(null);
  const [sources, setSources] = useState<Record<CardSource, boolean>>({ missed: true, starred: true, folder: true });
  const folders = useUserData<unknown>('folders');
  const stored = useUserData<unknown>('flashcards');
  const [current, setCurrent] = useState<Flashcard | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [studied, setStudied] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let live = true;
    listStarred()
      .then((list) => live && setStarred(list))
      .catch(() => live && setStarred([]));
    return () => {
      live = false;
    };
  }, []);

  const states = useMemo(() => {
    const out: Record<string, SrState> = {};
    for (const [k, v] of Object.entries(stored)) {
      const s = asSrState(v);
      if (s) out[k] = s;
    }
    return out;
  }, [stored]);

  const cards = useMemo(() => {
    const all: Flashcard[] = [];
    if (sources.missed) all.push(...cardsFromClueCards(missedClueCards(events)));
    if (sources.starred && starred) all.push(...cardsFromTossups(starred, 'starred'));
    if (sources.folder) {
      for (const f of folderList(folders)) {
        all.push(
          ...cardsFromTossups(
            f.questions.map((q) => ({
              id: q.id,
              questionSanitized: q.question,
              answerSanitized: q.answer,
              category: q.category,
            })),
            'folder',
            f.name,
          ),
        );
      }
    }
    return all;
  }, [events, starred, folders, sources]);

  const deck = useMemo(() => buildDeck(cards, states, now), [cards, states, now]);

  // Keep a card on screen while it is being answered; pick the next one from
  // the queue otherwise.
  useEffect(() => {
    if (current && deck.queue.some((c) => c.id === current.id)) return;
    setCurrent(deck.queue[0] ?? null);
    setFlipped(false);
  }, [deck, current]);

  const grade = (g: Grade) => {
    if (!current) return;
    const t = Date.now();
    setItem('flashcards', current.id, review(states[current.id], g, t), t);
    setStudied((n) => n + 1);
    setNow(t);
    setCurrent(null);
    setFlipped(false);
  };

  const noSources = !sources.missed && !sources.starred && !sources.folder;

  return (
    <ToolShell title="Flashcards" onExit={onExit}>
      <ChipRow>
        {SOURCES.map((s) => (
          <Chip
            key={s.id}
            label={s.label}
            pressed={sources[s.id]}
            onToggle={() => setSources((v) => ({ ...v, [s.id]: !v[s.id] }))}
          />
        ))}
      </ChipRow>
      <PillRow>
        <StatPill label="due" value={String(deck.dueCount)} tone={deck.dueCount > 0 ? 'accent' : 'neutral'} />
        <StatPill label="new" value={String(deck.newCount)} />
        <StatPill label="cards" value={String(deck.total)} />
        <StatPill label="today" value={String(studied)} tone="good" />
      </PillRow>

      {starred === null ? (
        <p className="tiny muted">Loading cards.</p>
      ) : noSources ? (
        <p className="lt-empty">Pick at least one source above.</p>
      ) : deck.total === 0 ? (
        <p className="lt-empty">
          <strong>No cards yet.</strong> Cards come from your missed clues (negs, late buzzes and
          misses in Practice), questions you star with ☆ during a tossup, and questions you save to
          a folder from the answer reveal.
        </p>
      ) : !current ? (
        <p className="lt-empty">
          <strong>All caught up.</strong>{' '}
          {deck.nextDue !== null ? `The next card is due ${when(deck.nextDue, now)}.` : 'Add more cards to keep going.'}
        </p>
      ) : (
        <article className="lt-card lt-flash" aria-live="polite">
          <header className="lt-card__head">
            <span className="lt-row">
              <span className="lt-chip">{current.category}</span>
              <span className="lt-chip">{current.label ?? SOURCES.find((s) => s.id === current.source)?.label}</span>
            </span>
            <span>{states[current.id] ? `box ${states[current.id]!.box}` : 'new'}</span>
          </header>
          <p className="lt-clue">{frontClue(current, states[current.id])}</p>
          {flipped ? (
            <>
              <p className="lt-answer">{current.answer}</p>
              <div className="lt-grades">
                {GRADES.map((g) => (
                  <Button key={g.id} small variant={g.id === 'good' ? 'primary' : 'default'} onClick={() => grade(g.id)}>
                    {g.label}
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <Button variant="primary" block onClick={() => setFlipped(true)}>
              Show answer
            </Button>
          )}
        </article>
      )}
      <p className="tiny muted">
        Again brings a card back in a few minutes. Good and Easy push it days out, and a card you
        know starts showing harder, earlier clues.
      </p>
    </ToolShell>
  );
}
